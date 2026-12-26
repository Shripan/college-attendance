/* ==========================================================
   RollCall — Supabase Auth & Database Adapter (backend.js)
   Works seamlessly with @supabase/supabase-js v2 loaded via CDN.
   Falls back cleanly to Local Mode when unconfigured.
   ========================================================== */

(function () {
  'use strict';

  const CONN_STORAGE_KEY = 'rollcall_supabase_conn_v1';

  let client = null;
  let activeConfig = { url: '', anonKey: '' };

  function readSavedConn() {
    try {
      const raw = localStorage.getItem(CONN_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.url && parsed.anonKey) return parsed;
    } catch {
      // ignore
    }
    return null;
  }

  function resolveConfig() {
    const fileCfg = window.ROLLCALL_CONFIG || {};
    const url = (fileCfg.SUPABASE_URL || '').trim();
    const anonKey = (fileCfg.SUPABASE_ANON_KEY || '').trim();
    if (url && anonKey) {
      return { url, anonKey, source: 'config.js' };
    }
    const saved = readSavedConn();
    if (saved) {
      return { url: saved.url.trim(), anonKey: saved.anonKey.trim(), source: 'browser' };
    }
    return { url: '', anonKey: '', source: 'none' };
  }

  function init() {
    const cfg = resolveConfig();
    activeConfig = cfg;
    if (!cfg.url || !cfg.anonKey) {
      client = null;
      return false;
    }
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      console.warn('RollCall: Supabase SDK did not load (check internet/CDN access).');
      client = null;
      return false;
    }
    client = window.supabase.createClient(cfg.url, cfg.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    return true;
  }

  function isConfigured() {
    return Boolean(client);
  }

  function getConfig() {
    return { ...activeConfig };
  }

  function saveBrowserConfig(url, anonKey) {
    const cleanUrl = String(url || '').trim().replace(/\/+$/, '');
    const cleanKey = String(anonKey || '').trim();
    if (!cleanUrl || !cleanKey) {
      localStorage.removeItem(CONN_STORAGE_KEY);
    } else {
      localStorage.setItem(CONN_STORAGE_KEY, JSON.stringify({ url: cleanUrl, anonKey: cleanKey }));
    }
    return init();
  }

  function requireClient() {
    if (!client) throw new Error('Cloud database is not configured.');
    return client;
  }

  // ---------------- Auth ----------------
  async function getSession() {
    if (!client) return null;
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    return data.session || null;
  }

  function onAuthStateChange(callback) {
    if (!client) return { unsubscribe: () => {} };
    const { data } = client.auth.onAuthStateChange((event, session) => {
      callback(event, session);
    });
    return data.subscription;
  }

  async function signIn(email, password) {
    const sb = requireClient();
    const { data, error } = await sb.auth.signInWithPassword({
      email: String(email).trim().toLowerCase(),
      password: String(password),
    });
    if (error) throw error;
    return data;
  }

  async function signUp(email, password, fullName, requestedRole = 'student', extra = {}) {
    const sb = requireClient();
    const safeReq = requestedRole === 'faculty' ? 'faculty' : 'student';
    const { data, error } = await sb.auth.signUp({
      email: String(email).trim().toLowerCase(),
      password: String(password),
      options: {
        data: {
          full_name: String(fullName || '').trim(),
          requested_role: safeReq,
          department: String(extra.department || '').trim(),
          semester: String(extra.semester || '').trim(),
          subject: String(extra.subject || '').trim(),
          roll_no: String(extra.rollNo || '').trim(),
        },
      },
    });
    if (error) throw error;
    return data;
  }

  async function resetPassword(email) {
    const sb = requireClient();
    const redirectTo = `${window.location.origin}${window.location.pathname}`;
    const { error } = await sb.auth.resetPasswordForEmail(String(email).trim().toLowerCase(), { redirectTo });
    if (error) throw error;
  }

  async function updatePassword(newPassword) {
    const sb = requireClient();
    const { data, error } = await sb.auth.updateUser({ password: String(newPassword) });
    if (error) throw error;
    return data;
  }

  async function signOut() {
    if (!client) return;
    const { error } = await client.auth.signOut();
    if (error) throw error;
  }

  // ---------------- Data Loading ----------------
  async function loadUserAccess(user) {
    const sb = requireClient();
    if (!user) return { profile: null, role: 'anon', status: 'none', crCourseIds: [] };

    const { data: profile, error: profErr } = await sb
      .from('profiles')
      .select('id, email, full_name, role, status, requested_role, department, semester, subject, roll_no')
      .eq('id', user.id)
      .maybeSingle();

    if (profErr) throw profErr;

    const userEmail = String(user.email || '').toLowerCase();
    const role = profile?.role || 'student';
    const status = role === 'admin' ? 'approved' : (profile?.status || 'pending');

    // Only load CR assignments if approved
    let crCourseIds = [];
    if (status === 'approved') {
      const { data: crRows, error: crErr } = await sb
        .from('course_editors')
        .select('id, course_id, user_id, email, cr_name, department, semester')
        .or(`user_id.eq.${user.id},email.ilike.${userEmail}`);

      if (crErr) throw crErr;
      crCourseIds = [...new Set((crRows || []).map((r) => r.course_id))];
    }

    return {
      profile: profile || { id: user.id, email: userEmail, full_name: userEmail.split('@')[0], role: 'student', status: 'pending' },
      role,
      status,
      crCourseIds,
    };
  }

  async function fetchAllData() {
    const sb = requireClient();
    const [settingsRes, deptsRes, coursesRes, studentsRes, sessionsRes, editorsRes, dailyRes, dirRes] = await Promise.all([
      sb.from('app_settings').select('*').eq('id', 1).maybeSingle(),
      sb.from('departments').select('name').order('name', { ascending: true }),
      sb.from('courses').select('*').order('code', { ascending: true }),
      sb.from('students').select('*').order('roll', { ascending: true }),
      sb.from('sessions').select('*').order('date', { ascending: true }),
      sb.from('course_editors').select('id, course_id, user_id, cr_name, department, semester, email, role').order('created_at', { ascending: true }),
      sb.from('daily_attendance').select('*').order('date', { ascending: true }),
      sb.from('student_directory').select('*').order('roll', { ascending: true }),
    ]);

    if (settingsRes.error) throw settingsRes.error;
    if (deptsRes.error && deptsRes.error.code !== '42P01') throw deptsRes.error;
    if (coursesRes.error) throw coursesRes.error;
    if (studentsRes.error) throw studentsRes.error;
    if (sessionsRes.error) throw sessionsRes.error;
    if (editorsRes.error) throw editorsRes.error;
    if (dailyRes.error && dailyRes.error.code !== '42P01') throw dailyRes.error;
    if (dirRes.error && dirRes.error.code !== '42P01') throw dirRes.error;

    const departments = (deptsRes.data || []).map((d) => d.name);

    const sRow = settingsRes.data;
    const settings = sRow
      ? {
          institution: sRow.institution,
          department: sRow.department,
          term: sRow.term,
          instructor: sRow.instructor,
          defaultThreshold: Number(sRow.default_threshold),
          lateWeight: Number(sRow.late_weight),
          excusedPolicy: sRow.excused_policy,
          campusLat: sRow.campus_lat !== null && sRow.campus_lat !== undefined ? Number(sRow.campus_lat) : null,
          campusLng: sRow.campus_lng !== null && sRow.campus_lng !== undefined ? Number(sRow.campus_lng) : null,
          campusRadiusM: Number(sRow.campus_radius_m) || 200,
        }
      : null;

    const courses = (coursesRes.data || []).map((c) => ({
      id: c.id,
      code: c.code,
      semester: c.semester || '',
      department: c.department || '',
      facultyName: c.faculty_name || '',
      facultyEmail: c.faculty_email || '',
      title: c.title,
      room: c.room || '',
      schedule: c.schedule || '',
      credits: Number(c.credits) || 4,
      threshold: Number(c.threshold) || 75,
      defaultSlot: c.default_slot || 'Lecture 1 (09:00)',
    }));

    const studentsByCourse = {};
    courses.forEach((c) => {
      studentsByCourse[c.id] = [];
    });
    (studentsRes.data || []).forEach((st) => {
      if (!studentsByCourse[st.course_id]) studentsByCourse[st.course_id] = [];
      studentsByCourse[st.course_id].push({
        id: st.id,
        roll: st.roll,
        name: st.name,
        email: st.email || '',
        year: st.year || '',
      });
    });

    const courseEditorsByCourse = {};
    courses.forEach((c) => {
      courseEditorsByCourse[c.id] = [];
    });
    (editorsRes.data || []).forEach((ed) => {
      if (!courseEditorsByCourse[ed.course_id]) courseEditorsByCourse[ed.course_id] = [];
      courseEditorsByCourse[ed.course_id].push({
        id: ed.id,
        courseId: ed.course_id,
        userId: ed.user_id,
        crName: ed.cr_name || '',
        department: ed.department || '',
        semester: ed.semester || '',
        email: ed.email,
        role: ed.role || 'cr',
      });
    });

    const sessions = (sessionsRes.data || []).map((s) => ({
      id: s.id,
      courseId: s.course_id,
      date: s.date,
      slot: s.slot,
      topic: s.topic || '',
      records: s.records || {},
      notes: s.notes || {},
      updatedAt: s.updated_at,
    }));

    const dailyAttendance = (dailyRes.data || []).map((d) => ({
      id: d.id,
      department: d.department || '',
      semester: d.semester || '',
      date: d.date,
      notesHeader: d.notes_header || '',
      records: d.records || {},
      notes: d.notes || {},
      studentsMeta: d.students_meta || {},
      updatedAt: d.updated_at,
    }));

    const studentDirectory = (dirRes.data || []).map((st) => ({
      id: st.id,
      department: st.department || '',
      semester: st.semester || '',
      roll: st.roll,
      name: st.name,
      gender: st.gender || '',
      caste: st.caste || '',
      email: st.email || '',
    }));

    return { settings, departments, courses, studentsByCourse, courseEditorsByCourse, sessions, dailyAttendance, studentDirectory };
  }

  // ---------------- Mutations ----------------
  async function saveSettings(settings) {
    const sb = requireClient();
    const { error } = await sb.from('app_settings').upsert({
      id: 1,
      institution: settings.institution,
      department: settings.department || '',
      term: settings.term || '',
      instructor: settings.instructor || '',
      default_threshold: Number(settings.defaultThreshold) || 75,
      late_weight: Number(settings.lateWeight),
      excused_policy: settings.excusedPolicy || 'exclude',
      campus_lat: settings.campusLat !== null && settings.campusLat !== undefined && settings.campusLat !== '' ? Number(settings.campusLat) : null,
      campus_lng: settings.campusLng !== null && settings.campusLng !== undefined && settings.campusLng !== '' ? Number(settings.campusLng) : null,
      campus_radius_m: Number(settings.campusRadiusM) || 200,
      updated_at: new Date().toISOString(),
    });
    if (error) throw error;
  }

  async function addDepartment(name, userId) {
    const sb = requireClient();
    const { error } = await sb.from('departments').upsert({ name: String(name).trim(), created_by: userId || null });
    if (error) throw error;
  }

  async function removeDepartment(name) {
    const sb = requireClient();
    const { error } = await sb.from('departments').delete().eq('name', String(name).trim());
    if (error) throw error;
  }

  async function upsertCourse(course, userId) {
    const sb = requireClient();
    const { error } = await sb.from('courses').upsert({
      id: course.id,
      code: course.code,
      semester: course.semester || '',
      department: course.department || '',
      faculty_name: course.facultyName || '',
      faculty_email: course.facultyEmail || '',
      title: course.title,
      room: course.room || '',
      schedule: course.schedule || '',
      credits: Number(course.credits) || 4,
      threshold: Number(course.threshold) || 75,
      default_slot: course.defaultSlot || 'Lecture 1 (09:00)',
      created_by: userId || null,
    });
    if (error) throw error;
  }

  async function deleteCourse(courseId) {
    const sb = requireClient();
    const { error } = await sb.from('courses').delete().eq('id', courseId);
    if (error) throw error;
  }

  async function upsertStudent(courseId, student) {
    const sb = requireClient();
    const { error } = await sb.from('students').upsert({
      id: student.id,
      course_id: courseId,
      roll: student.roll,
      name: student.name,
      email: student.email || '',
      year: student.year || '',
    });
    if (error) throw error;
  }

  async function bulkInsertStudents(courseId, students) {
    if (!students.length) return;
    const sb = requireClient();
    const rows = students.map((st) => ({
      id: st.id,
      course_id: courseId,
      roll: st.roll,
      name: st.name,
      email: st.email || '',
      year: st.year || '',
    }));
    const { error } = await sb.from('students').upsert(rows, { onConflict: 'course_id,roll' });
    if (error) throw error;
  }

  async function deleteStudent(studentId) {
    const sb = requireClient();
    const { error } = await sb.from('students').delete().eq('id', studentId);
    if (error) throw error;
  }

  async function upsertSession(session, userId) {
    const sb = requireClient();
    const { error } = await sb.from('sessions').upsert({
      id: session.id,
      course_id: session.courseId,
      date: session.date,
      slot: session.slot,
      topic: session.topic || '',
      records: session.records || {},
      notes: session.notes || {},
      updated_by: userId || null,
      updated_at: new Date().toISOString(),
    });
    if (error) throw error;
  }

  async function deleteSession(sessionId) {
    const sb = requireClient();
    const { error } = await sb.from('sessions').delete().eq('id', sessionId);
    if (error) throw error;
  }

  // ---------------- Main Attendance (Day Attendance — separate from subject sessions) ----------------
  async function upsertDailyAttendance(entry, userId) {
    const sb = requireClient();
    const { error } = await sb.from('daily_attendance').upsert(
      {
        id: entry.id,
        department: entry.department || '',
        semester: entry.semester || '',
        date: entry.date,
        notes_header: entry.notesHeader || '',
        records: entry.records || {},
        notes: entry.notes || {},
        students_meta: entry.studentsMeta || {},
        updated_by: userId || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'department,semester,date' }
    );
    if (error) throw error;
  }

  async function deleteDailyAttendance(entryId) {
    const sb = requireClient();
    const { error } = await sb.from('daily_attendance').delete().eq('id', entryId);
    if (error) throw error;
  }

  // ---------------- Master Student Directory (Admin-only in Settings) ----------------
  async function upsertDirectoryStudent(student, userId) {
    const sb = requireClient();
    const { error } = await sb.from('student_directory').upsert(
      {
        id: student.id,
        department: student.department || '',
        semester: student.semester || '',
        roll: student.roll,
        name: student.name,
        gender: student.gender || '',
        caste: student.caste || '',
        email: student.email || '',
        created_by: userId || null,
      },
      { onConflict: 'department,roll' }
    );
    if (error) throw error;
  }

  async function deleteDirectoryStudent(studentId) {
    const sb = requireClient();
    const { error } = await sb.from('student_directory').delete().eq('id', studentId);
    if (error) throw error;
  }

  // ---------------- Class CR Access Management (Faculty/Admin only) ----------------
  async function addCourseEditor(courseId, payload, assignedBy) {
    const sb = requireClient();
    const cleanEmail = String(payload.email || '').trim().toLowerCase();
    const cleanName = String(payload.crName || '').trim();
    const cleanDept = String(payload.department || '').trim();
    const cleanSem = String(payload.semester || '').trim();
    if (!cleanEmail) throw new Error('Email is required.');
    const { data, error } = await sb
      .from('course_editors')
      .insert({
        course_id: courseId,
        cr_name: cleanName,
        department: cleanDept,
        semester: cleanSem,
        email: cleanEmail,
        role: 'cr',
        assigned_by: assignedBy || null,
      })
      .select('id, course_id, user_id, cr_name, department, semester, email, role')
      .single();
    if (error) throw error;
    return {
      id: data.id,
      courseId: data.course_id,
      userId: data.user_id,
      crName: data.cr_name || '',
      department: data.department || '',
      semester: data.semester || '',
      email: data.email,
      role: data.role,
    };
  }

  async function removeCourseEditor(editorId) {
    const sb = requireClient();
    const { error } = await sb.from('course_editors').delete().eq('id', editorId);
    if (error) throw error;
  }

  // ---------------- Admin Role & Approval Management ----------------
  async function listProfiles() {
    const sb = requireClient();
    const { data, error } = await sb
      .from('profiles')
      .select('id, email, full_name, role, status, requested_role, department, semester, subject, roll_no, created_at')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }

  async function updateUserRole(profileId, newRole) {
    const sb = requireClient();
    const { error } = await sb.from('profiles').update({ role: newRole, updated_at: new Date().toISOString() }).eq('id', profileId);
    if (error) throw error;
  }

  async function updateUserStatus(profileId, newStatus) {
    const sb = requireClient();
    const { error } = await sb.from('profiles').update({ status: newStatus, updated_at: new Date().toISOString() }).eq('id', profileId);
    if (error) throw error;
  }

  // ---------------- Migration Helper ----------------
  async function pushLocalStateToCloud(localState, userId) {
    const sb = requireClient();
    if (localState.settings) {
      await saveSettings(localState.settings);
    }
    if (Array.isArray(localState.departments) && localState.departments.length) {
      const deptRows = localState.departments.filter(Boolean).map((name) => ({ name: String(name).trim(), created_by: userId || null }));
      const { error } = await sb.from('departments').upsert(deptRows, { onConflict: 'name' });
      if (error && error.code !== '42P01') throw error;
    }
    if (localState.courses?.length) {
      const courseRows = localState.courses.map((c) => ({
        id: c.id,
        code: c.code,
        semester: c.semester || '',
        department: c.department || '',
        faculty_name: c.facultyName || '',
        faculty_email: c.facultyEmail || '',
        title: c.title,
        room: c.room || '',
        schedule: c.schedule || '',
        credits: Number(c.credits) || 4,
        threshold: Number(c.threshold) || 75,
        default_slot: c.defaultSlot || 'Lecture 1 (09:00)',
        created_by: userId || null,
      }));
      const { error } = await sb.from('courses').upsert(courseRows);
      if (error) throw error;
    }

    const allStudents = [];
    Object.entries(localState.studentsByCourse || {}).forEach(([courseId, list]) => {
      (list || []).forEach((st) => {
        allStudents.push({
          id: st.id,
          course_id: courseId,
          roll: st.roll,
          name: st.name,
          email: st.email || '',
          year: st.year || '',
        });
      });
    });
    if (allStudents.length) {
      const { error } = await sb.from('students').upsert(allStudents);
      if (error) throw error;
    }

    if (localState.sessions?.length) {
      const sessionRows = localState.sessions.map((s) => ({
        id: s.id,
        course_id: s.courseId,
        date: s.date,
        slot: s.slot,
        topic: s.topic || '',
        records: s.records || {},
        notes: s.notes || {},
        updated_by: userId || null,
        updated_at: s.updatedAt || new Date().toISOString(),
      }));
      const { error } = await sb.from('sessions').upsert(sessionRows);
      if (error) throw error;
    }

    const crRows = [];
    Object.entries(localState.courseEditorsByCourse || {}).forEach(([courseId, list]) => {
      (list || []).forEach((ed) => {
        if (!ed.email) return;
        crRows.push({
          course_id: courseId,
          cr_name: ed.crName || '',
          department: ed.department || '',
          semester: ed.semester || '',
          email: String(ed.email).trim().toLowerCase(),
          role: 'cr',
          assigned_by: userId || null,
        });
      });
    });
    if (crRows.length) {
      const { error } = await sb.from('course_editors').upsert(crRows, { onConflict: 'course_id,email' });
      if (error) throw error;
    }
  }

  // ---------------- GPS + Live Camera Check-In Verification ----------------
  function mapCheckinSession(row) {
    if (!row) return null;
    return {
      id: row.id,
      courseId: row.course_id,
      date: row.date,
      slot: row.slot,
      code: row.code,
      expiresAt: row.expires_at,
      isActive: Boolean(row.is_active),
      requireGps: Boolean(row.require_gps),
      requireCamera: Boolean(row.require_camera),
      campusLat: row.campus_lat !== null && row.campus_lat !== undefined ? Number(row.campus_lat) : null,
      campusLng: row.campus_lng !== null && row.campus_lng !== undefined ? Number(row.campus_lng) : null,
      campusRadiusM: Number(row.campus_radius_m) || 200,
      createdAt: row.created_at,
    };
  }

  function mapCheckinSubmission(row) {
    if (!row) return null;
    return {
      id: row.id,
      checkinSessionId: row.checkin_session_id,
      courseId: row.course_id,
      studentId: row.student_id,
      submittedBy: row.submitted_by,
      studentRoll: row.student_roll,
      studentName: row.student_name,
      lat: row.lat !== null && row.lat !== undefined ? Number(row.lat) : null,
      lng: row.lng !== null && row.lng !== undefined ? Number(row.lng) : null,
      accuracyM: row.accuracy_m !== null && row.accuracy_m !== undefined ? Number(row.accuracy_m) : null,
      distanceM: row.distance_m !== null && row.distance_m !== undefined ? Number(row.distance_m) : null,
      withinGeofence: Boolean(row.within_geofence),
      photoDataUrl: row.photo_data_url || '',
      codeEntered: row.code_entered,
      status: row.status || 'pending',
      reviewedBy: row.reviewed_by,
      reviewedAt: row.reviewed_at,
      createdAt: row.created_at,
    };
  }

  async function createCheckinSession(ses, userId) {
    const sb = requireClient();
    const { data, error } = await sb
      .from('checkin_sessions')
      .insert({
        id: ses.id,
        course_id: ses.courseId,
        date: ses.date,
        slot: ses.slot,
        code: ses.code,
        expires_at: ses.expiresAt,
        is_active: true,
        require_gps: Boolean(ses.requireGps),
        require_camera: Boolean(ses.requireCamera),
        campus_lat: ses.campusLat !== null && ses.campusLat !== undefined ? Number(ses.campusLat) : null,
        campus_lng: ses.campusLng !== null && ses.campusLng !== undefined ? Number(ses.campusLng) : null,
        campus_radius_m: Number(ses.campusRadiusM) || 200,
        created_by: userId || null,
      })
      .select('*')
      .single();
    if (error) throw error;
    return mapCheckinSession(data);
  }

  async function closeCheckinSession(sessionId) {
    const sb = requireClient();
    const { error } = await sb
      .from('checkin_sessions')
      .update({ is_active: false })
      .eq('id', sessionId);
    if (error) throw error;
  }

  async function fetchCheckinSessions(courseId) {
    const sb = requireClient();
    let q = sb.from('checkin_sessions').select('*').order('created_at', { ascending: false }).limit(20);
    if (courseId) q = q.eq('course_id', courseId);
    const { data, error } = await q;
    if (error) throw error;
    return (data || []).map(mapCheckinSession);
  }

  async function findActiveCheckinByCode(courseId, code) {
    const sb = requireClient();
    const { data, error } = await sb
      .from('checkin_sessions')
      .select('*')
      .eq('course_id', courseId)
      .eq('code', String(code).trim())
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return mapCheckinSession(data);
  }

  async function submitCheckin(sub, userId) {
    const sb = requireClient();
    const { data, error } = await sb
      .from('checkin_submissions')
      .insert({
        id: sub.id,
        checkin_session_id: sub.checkinSessionId,
        course_id: sub.courseId,
        student_id: sub.studentId,
        submitted_by: userId || null,
        student_roll: sub.studentRoll,
        student_name: sub.studentName,
        lat: sub.lat,
        lng: sub.lng,
        accuracy_m: sub.accuracyM,
        distance_m: sub.distanceM,
        within_geofence: Boolean(sub.withinGeofence),
        photo_data_url: sub.photoDataUrl || null,
        code_entered: String(sub.codeEntered).trim(),
        status: 'pending',
      })
      .select('*')
      .single();
    if (error) throw error;
    return mapCheckinSubmission(data);
  }

  async function fetchCheckinSubmissions(checkinSessionId) {
    const sb = requireClient();
    const { data, error } = await sb
      .from('checkin_submissions')
      .select('*')
      .eq('checkin_session_id', checkinSessionId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(mapCheckinSubmission);
  }

  async function reviewCheckinSubmission(submissionId, status, reviewerId) {
    const sb = requireClient();
    const { error } = await sb
      .from('checkin_submissions')
      .update({
        status,
        reviewed_by: reviewerId || null,
        reviewed_at: new Date().toISOString(),
      })
      .eq('id', submissionId);
    if (error) throw error;
  }

  async function verifyPortalPasscode(portal, passcode) {
    const sb = requireClient();
    const { data, error } = await sb.rpc('verify_portal_passcode', {
      p_portal: String(portal),
      p_passcode: String(passcode || ''),
    });
    if (error) throw error;
    return Boolean(data);
  }

  async function setPortalPasscode(portal, newPasscode) {
    const sb = requireClient();
    const { error } = await sb.rpc('set_portal_passcode', {
      p_portal: String(portal),
      p_new_passcode: String(newPasscode || ''),
    });
    if (error) throw error;
  }

  async function getPortalPasscodeStatus() {
    const sb = requireClient();
    const { data, error } = await sb.rpc('get_portal_passcode_status');
    if (error) throw error;
    return data || [];
  }

  // ---------------- Google AI (Gemini) Oversight via Edge Function ----------------
  async function askGeminiAssistant(question, context) {
    const sb = requireClient();
    const { data, error } = await sb.functions.invoke('gemini-assistant', {
      body: { question, context },
    });
    if (error) {
      // Distinguish undeployed function cleanly
      throw new Error(error.message || 'Could not reach the Google AI Edge Function.');
    }
    return data || {};
  }

  window.RollCallBackend = {
    init,
    isConfigured,
    getConfig,
    saveBrowserConfig,
    getSession,
    onAuthStateChange,
    signIn,
    signUp,
    resetPassword,
    updatePassword,
    signOut,
    loadUserAccess,
    fetchAllData,
    saveSettings,
    addDepartment,
    removeDepartment,
    upsertCourse,
    deleteCourse,
    upsertStudent,
    bulkInsertStudents,
    deleteStudent,
    upsertSession,
    deleteSession,
    upsertDailyAttendance,
    deleteDailyAttendance,
    upsertDirectoryStudent,
    deleteDirectoryStudent,
    addCourseEditor,
    removeCourseEditor,
    listProfiles,
    updateUserRole,
    updateUserStatus,
    pushLocalStateToCloud,
    createCheckinSession,
    closeCheckinSession,
    fetchCheckinSessions,
    findActiveCheckinByCode,
    submitCheckin,
    fetchCheckinSubmissions,
    reviewCheckinSubmission,
    verifyPortalPasscode,
    setPortalPasscode,
    getPortalPasscodeStatus,
    askGeminiAssistant,
  };
})();
