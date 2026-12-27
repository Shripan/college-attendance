/* ==========================================================
   Easy Roll — College Classroom Attendance Application Logic
   ========================================================== */

(function () {
  'use strict';

  const VIEW_META = {
    dashboard: { title: 'Dashboard', subtitle: 'Overview of classroom attendance, trends, and shortage alerts' },
    take: { title: 'Take Attendance', subtitle: 'Mark student presence for a lecture, lab, or tutorial session' },
    verify: { title: 'Verify Check-In', subtitle: 'Live GPS geofence and watermarked camera selfie verification' },
    ai: { title: 'AI Oversight', subtitle: 'Google AI (Gemini) shortage threats, campus presence & bunk alerts' },
    register: { title: 'Register & History', subtitle: 'Complete attendance matrix grid and past session log' },
    courses: { title: 'Courses & Students', subtitle: 'Manage subjects, departments, and student rosters' },
    faculty: { title: 'Faculty & Subjects', subtitle: 'Faculty directory grouped with their assigned subjects and CRs' },
    reports: { title: 'Reports & Export', subtitle: 'Official printable sheets and downloadable CSV summaries' },
    settings: { title: 'Settings', subtitle: 'Institution headers, attendance policies, and local backups' },
  };

  const DEFAULT_DEPARTMENTS = [
    'Information Technology',
    'Electronics & Communication',
    'Electrical Engineering',
    'Mechanical Engineering',
    'Civil Engineering',
    'Data Science & AI',
    'Mathematics & Humanities',
    'Business Administration',
  ];

  let state = loadState();
  if (!state.courseEditorsByCourse) state.courseEditorsByCourse = {};
  if (!Array.isArray(state.departments)) state.departments = [...DEFAULT_DEPARTMENTS];
  if (!Array.isArray(state.checkinSessions)) state.checkinSessions = [];
  if (!Array.isArray(state.checkinSubmissions)) state.checkinSubmissions = [];
  if (!Array.isArray(state.dailyAttendance)) state.dailyAttendance = [];
  if (!Array.isArray(state.studentDirectory)) state.studentDirectory = [];

  // Runtime state for GPS + Live Camera Check-In Verification
  let verifyTab = 'desk';
  let activeCheckinSession = null;
  let verifySubmissions = [];
  let checkinTimerHandle = null;
  let cameraStream = null;
  let stuCapture = {
    lat: null,
    lng: null,
    accuracyM: null,
    distanceM: null,
    withinGeofence: false,
    photoDataUrl: '',
  };
  let currentView = 'dashboard';
  let trendScope = 'all';
  let registerSubView = 'matrix';
  let dashDeptFilter = 'all';
  let takeDeptFilter = 'all';
  let takeSemesterFilter = 'all';
  let takeMode = 'subject'; // 'subject' | 'main'
  let registerDailyDept = 'all';
  let registerDailySem = 'all';
  let coursesDeptFilter = 'all';
  let subFilterDept = 'all';
  let subFilterSem = 'all';
  let dirFilterDept = 'all';
  let dirFilterSem = 'all';
  let dirSearch = '';
  let aiDeptFilter = 'all';
  let verifyDeptFilter = 'all';
  let verifySemFilter = 'all';
  let stuVerifyDeptFilter = 'all';
  let stuVerifySemFilter = 'all';
  let aiAuditDate = getTodayISO();
  let aiLastGpsProofs = [];
  let manageCourseId = state.activeCourseId || (state.courses[0] && state.courses[0].id) || null;

  function getAllDepartments() {
    const set = new Set(Array.isArray(state.departments) ? state.departments : DEFAULT_DEPARTMENTS);
    if (state.settings?.department) set.add(state.settings.department);
    state.courses.forEach((c) => {
      if (c.department) set.add(c.department);
    });
    Object.values(state.courseEditorsByCourse || {}).forEach((list) => {
      (list || []).forEach((e) => {
        if (e.department) set.add(e.department);
      });
    });
    return [...set].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  function syncDepartmentControls() {
    const allDepts = getAllDepartments();
    const dl = $('#departmentOptions');
    if (dl) {
      dl.innerHTML = allDepts.map((d) => `<option value="${esc(d)}"></option>`).join('');
    }
    const filterMap = [
      ['#dashDeptFilter', dashDeptFilter],
      ['#takeDeptSelect', takeDeptFilter],
      ['#coursesDeptFilter', coursesDeptFilter],
    ];
    filterMap.forEach(([sel, val]) => {
      const el = $(sel);
      if (!el) return;
      el.innerHTML = `<option value="all">All Departments</option>` + allDepts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
      el.value = allDepts.includes(val) ? val : 'all';
    });
  }

  // Cloud Auth & Role-Based Access State
  const backend = window.RollCallBackend || null;
  let auth = {
    cloudEnabled: false,
    user: null,
    profile: null,
    role: 'local', // 'local' | 'anon' | 'student' | 'faculty' | 'admin'
    status: 'approved', // 'pending' | 'approved' | 'rejected' | 'none'
    crCourseIds: [],
    portal: 'student', // 'admin' | 'faculty' | 'student'
    mode: 'signin',
    syncing: false,
  };

  const PORTAL_META = {
    admin: {
      title: 'Admin Login',
      subtitle: 'Institution owner portal — approvals, roles, settings & GPS geofence',
      submitSignin: 'Sign In as Admin',
      emailPlaceholder: 'owner@gmail.com',
      allowSignup: false,
      needsPasscode: false,
      footnote: 'Admin access is strictly restricted to accounts promoted by the institution owner.',
    },
    faculty: {
      title: 'Faculty Login',
      subtitle: 'Teachers portal — sign in with your personal Gmail + Faculty common password',
      submitSignin: 'Sign In as Faculty',
      submitSignup: 'Request Faculty Account',
      emailPlaceholder: 'yourname@gmail.com',
      passcodeLabel: 'Faculty Common Password *',
      passcodePlaceholder: 'Enter Faculty common password',
      allowSignup: true,
      needsPasscode: true,
      footnote: 'Use your personal @gmail.com plus the Faculty common password. New signups require Admin approval.',
    },
    student: {
      title: 'Student / CR Login',
      subtitle: 'Sign in with your personal Gmail + Student common password (CRs use this too)',
      submitSignin: 'Sign In as Student',
      submitSignup: 'Create Student Account',
      emailPlaceholder: 'yourname@gmail.com',
      passcodeLabel: 'Student Common Password *',
      passcodePlaceholder: 'Enter Student common password',
      allowSignup: true,
      needsPasscode: true,
      footnote: 'Use your personal @gmail.com plus the Student common password. New signups require Admin approval.',
    },
  };
  let adminProfilesCache = [];
  let adminStatusFilter = 'all';

  function isApproved() {
    if (!isCloud() || !auth.user) return true;
    return auth.role === 'admin' || auth.status === 'approved';
  }

  function isCloud() {
    return auth.cloudEnabled && Boolean(backend && backend.isConfigured());
  }
  function isAdmin() {
    return !isCloud() ? false : auth.role === 'admin';
  }
  function isFaculty() {
    if (!isCloud()) return true; // Local offline demo mode allows full editing
    return isApproved() && (auth.role === 'admin' || auth.role === 'faculty');
  }
  function isCourseCr(courseId) {
    if (!isCloud() || !courseId || !isApproved()) return false;
    return auth.crCourseIds.includes(courseId);
  }
  function canEditAttendance(courseId) {
    if (!isCloud()) return true;
    return isApproved() && (isFaculty() || isCourseCr(courseId));
  }
  function getCourseEditors(courseId) {
    return (state.courseEditorsByCourse && state.courseEditorsByCourse[courseId]) || [];
  }
  function getDisplayRole() {
    if (!isCloud()) return null;
    if (!auth.user) return { label: 'Signed Out', cls: 'student' };
    if (auth.role === 'admin') return { label: 'Admin', cls: 'admin' };
    if (auth.status === 'rejected') return { label: 'Rejected', cls: 'admin' };
    if (auth.status !== 'approved') return { label: 'Pending', cls: 'cr' };
    if (auth.role === 'faculty') return { label: 'Faculty', cls: 'faculty' };
    if (auth.crCourseIds.length) return { label: 'Class CR', cls: 'cr' };
    return { label: 'Student', cls: 'student' };
  }

  // Draft state for "Take Attendance" screen
  let draft = {
    courseId: state.activeCourseId || (state.courses[0] && state.courses[0].id) || null,
    date: getTodayISO(),
    slot: (state.courses[0] && state.courses[0].defaultSlot) || 'Lecture 1 (09:00)',
    topic: '',
    records: {},
    notes: {},
    dirty: false,
    existingSessionId: null,
    filter: 'all',
    search: '',
    sort: 'roll',
    activeRowIdx: 0,
  };

  let focusIndex = 0;

  // ================= Utilities =================
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/);
    return ((parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '')).toUpperCase();
  }

  function formatShortDate(iso) {
    if (!iso) return '';
    const d = new Date(`${iso}T12:00:00`);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function formatLongDate(iso) {
    if (!iso) return '';
    const d = new Date(`${iso}T12:00:00`);
    return d.toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
  }

  function csvCell(val) {
    const s = String(val ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function toast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    $('#toastContainer').appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateX(16px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3000);
  }

  function getCourse(id) {
    return state.courses.find((c) => c.id === id) || null;
  }

  function getCourseThreshold(course) {
    return Number(course?.threshold || state.settings.defaultThreshold || 75);
  }

  function getEnrolledRoster(courseId) {
    return state.studentsByCourse[courseId] || [];
  }

  function findDirectoryStudentByRoll(roll, dept) {
    const target = String(roll || '').trim().toLowerCase();
    if (!target) return null;
    const list = state.studentDirectory || [];
    if (dept) {
      const exact = list.find((d) => (d.roll || '').trim().toLowerCase() === target && (!d.department || d.department === dept));
      if (exact) return exact;
    }
    return list.find((d) => (d.roll || '').trim().toLowerCase() === target) || null;
  }

  function getRoster(courseId) {
    const enrolled = getEnrolledRoster(courseId);
    const course = getCourse(courseId);
    if (!course || !Array.isArray(state.studentDirectory) || !state.studentDirectory.length) {
      return enrolled;
    }
    const seenRolls = new Set();
    const merged = enrolled.map((st) => {
      const rk = (st.roll || '').trim().toLowerCase();
      if (rk) seenRolls.add(rk);
      const dir = findDirectoryStudentByRoll(st.roll, course.department);
      if (dir && (!st.gender || !st.caste)) {
        return { ...st, gender: st.gender || dir.gender || '', caste: st.caste || dir.caste || '' };
      }
      return st;
    });
    state.studentDirectory.forEach((st) => {
      if (course.department && st.department && st.department.toLowerCase() !== course.department.toLowerCase()) return;
      if (course.semester && st.semester && st.semester !== course.semester) return;
      const rk = (st.roll || '').trim().toLowerCase();
      if (!rk || seenRolls.has(rk)) return;
      seenRolls.add(rk);
      merged.push({
        id: st.id,
        roll: st.roll,
        name: st.name,
        email: st.email || '',
        year: st.semester || '',
        gender: st.gender || '',
        caste: st.caste || '',
        fromDirectory: true,
      });
    });
    return merged;
  }

  async function syncDirectoryToCourse(course) {
    if (!course || !Array.isArray(state.studentDirectory) || !state.studentDirectory.length) return 0;
    const enrolled = getEnrolledRoster(course.id);
    const existingRolls = new Set(enrolled.map((s) => (s.roll || '').trim().toLowerCase()));
    const toAdd = [];
    state.studentDirectory.forEach((st) => {
      if (course.department && st.department && st.department.toLowerCase() !== course.department.toLowerCase()) return;
      if (course.semester && st.semester && st.semester !== course.semester) return;
      const rk = (st.roll || '').trim().toLowerCase();
      if (!rk || existingRolls.has(rk)) return;
      existingRolls.add(rk);
      const slug = rk.replace(/[^a-z0-9]/g, '');
      toAdd.push({
        id: `stu_${course.id}_${slug || Date.now().toString(36)}`,
        roll: st.roll,
        name: st.name,
        email: st.email || '',
        year: st.semester || course.semester || '',
      });
    });
    if (!toAdd.length) return 0;
    if (isCloud() && isFaculty()) {
      await backend.bulkInsertStudents(course.id, toAdd);
    }
    if (!state.studentsByCourse[course.id]) state.studentsByCourse[course.id] = [];
    state.studentsByCourse[course.id].push(...toAdd);
    return toAdd.length;
  }

  async function syncDirectoryToAllCourses() {
    let total = 0;
    for (const c of state.courses) {
      total += await syncDirectoryToCourse(c);
    }
    saveState(state);
    return total;
  }

  function getCourseSessions(courseId, fromDate, toDate) {
    return state.sessions
      .filter((s) => s.courseId === courseId)
      .filter((s) => (!fromDate || s.date >= fromDate) && (!toDate || s.date <= toDate))
      .sort((a, b) => a.date.localeCompare(b.date) || a.slot.localeCompare(b.slot));
  }

  /** Attendance calculation respecting lateWeight & excusedPolicy */
  function computeRateFromCounts(counts) {
    const lateW = Number(state.settings.lateWeight ?? 1);
    const excusedPolicy = state.settings.excusedPolicy || 'exclude';

    let num = counts.P + counts.L * lateW;
    let den = counts.P + counts.A + counts.L;
    if (excusedPolicy === 'present') {
      num += counts.E;
      den += counts.E;
    }
    if (den === 0) return null;
    return Math.round((num / den) * 1000) / 10;
  }

  function getStudentStats(courseId, studentId, sessionsOverride) {
    const sessions = sessionsOverride || getCourseSessions(courseId);
    const counts = { P: 0, A: 0, L: 0, E: 0, U: 0 };
    sessions.forEach((s) => {
      const st = s.records?.[studentId] || 'U';
      if (counts[st] !== undefined) counts[st] += 1;
    });
    const rate = computeRateFromCounts(counts);
    const marked = counts.P + counts.A + counts.L + counts.E;
    return { ...counts, marked, totalSessions: sessions.length, rate };
  }

  function getSessionCounts(session, roster) {
    const list = roster || getRoster(session.courseId);
    const counts = { P: 0, A: 0, L: 0, E: 0, U: 0 };
    list.forEach((st) => {
      const val = session.records?.[st.id] || 'U';
      counts[val] = (counts[val] || 0) + 1;
    });
    return { ...counts, total: list.length, rate: computeRateFromCounts(counts) };
  }

  function getCourseAvgRate(courseId) {
    const sessions = getCourseSessions(courseId);
    const roster = getRoster(courseId);
    if (!sessions.length || !roster.length) return null;
    const totals = { P: 0, A: 0, L: 0, E: 0 };
    sessions.forEach((s) => {
      roster.forEach((st) => {
        const v = s.records?.[st.id];
        if (v && totals[v] !== undefined) totals[v] += 1;
      });
    });
    return computeRateFromCounts(totals);
  }

  function rateClass(rate, threshold) {
    if (rate === null) return 'none';
    if (rate >= threshold + 10) return 'good';
    if (rate >= threshold) return 'warn';
    return 'bad';
  }

  function eligibilityBadge(rate, threshold) {
    if (rate === null) return { label: 'No Data', cls: 'badge-neutral', key: 'none' };
    if (rate < threshold) return { label: 'Shortage', cls: 'badge-danger', key: 'shortage' };
    if (rate < threshold + 10) return { label: 'Warning', cls: 'badge-warning', key: 'warning' };
    return { label: 'Eligible', cls: 'badge-success', key: 'eligible' };
  }

  // ================= Theme & Shell Sync =================
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
    state.settings.theme = theme === 'dark' ? 'dark' : 'light';
    saveState(state);
  }

  function syncShellLabels() {
    const instEl = $('#sidebarInstitution');
    const instName = state.settings.institution || 'Faculty Portal';
    instEl.textContent = instName;
    instEl.title = instName;
    const sidebarTermEl = $('#sidebarTerm');
    if (sidebarTermEl) sidebarTermEl.textContent = state.settings.term || 'Current Term';
    const sidebarDeptEl = $('#sidebarDept');
    if (sidebarDeptEl) sidebarDeptEl.textContent = state.settings.department || '';
    $('#demoDataNote').classList.toggle('hidden', isCloud() || !state.isDemo);

    // Cloud & Auth UI in sidebar & topbar
    const dot = $('#cloudStatusDot');
    const lbl = $('#cloudStatusLabel');
    const roleEl = $('#sidebarRoleBadge');
    const topRoleEl = $('#topbarRoleBadge');
    const emailEl = $('#accountEmailText');
    const authBtn = $('#authActionBtn');
    const syncBtn = $('#cloudSyncBtn');
    const banner = $('#accessBanner');

    if (isCloud()) {
      syncBtn.classList.remove('hidden');
      syncBtn.classList.toggle('spinning', auth.syncing);
      if (auth.user) {
        dot.className = 'cloud-dot online';
        lbl.textContent = 'Cloud Sync';
        const r = getDisplayRole();
        roleEl.textContent = r.label;
        roleEl.className = `role-badge ${r.cls}`;
        if (topRoleEl) {
          topRoleEl.textContent = r.label;
          topRoleEl.className = `role-badge topbar-role-badge ${r.cls}`;
        }
        emailEl.textContent = auth.user.email || '';
        emailEl.classList.remove('hidden');
        $('#changeMyPasswordBtn')?.classList.remove('hidden');
        authBtn.textContent = 'Sign Out';
      } else {
        dot.className = 'cloud-dot warn';
        lbl.textContent = 'Cloud (Locked)';
        roleEl.classList.add('hidden');
        topRoleEl?.classList.add('hidden');
        emailEl.classList.add('hidden');
        $('#changeMyPasswordBtn')?.classList.add('hidden');
        authBtn.textContent = 'Sign In';
      }
    } else {
      syncBtn.classList.add('hidden');
      dot.className = 'cloud-dot';
      lbl.textContent = 'Local Mode';
      roleEl.classList.add('hidden');
      topRoleEl?.classList.add('hidden');
      emailEl.classList.add('hidden');
      $('#changeMyPasswordBtn')?.classList.add('hidden');
      authBtn.textContent = 'Connect / Sign In';
    }

    // Approval Gate (blocks unapproved/rejected users from entering Easy Roll)
    const gate = $('#approvalGate');
    const blocked = isCloud() && Boolean(auth.user) && !isApproved();
    $('#appShell').classList.toggle('approval-blocked', blocked);
    if (gate) {
      gate.classList.toggle('hidden', !blocked);
      if (blocked) {
        const isRej = auth.status === 'rejected';
        $('#approvalGateIcon').textContent = isRej ? '⛔' : '⏳';
        $('#approvalGateIcon').className = `approval-gate-icon${isRej ? ' rejected' : ''}`;
        $('#approvalGateTitle').textContent = isRej ? 'Access Not Approved' : 'Waiting for Admin Approval';
        $('#approvalGateMessage').textContent = isRej
          ? 'Your request to access Easy Roll was rejected by the Admin. Please contact your department administrator if you believe this is a mistake.'
          : 'Your account has been created successfully. For security, an Admin must manually approve your student or faculty account before you can enter Easy Roll.';
        $('#approvalGateEmail').textContent = auth.user.email || '';
        $('#checkApprovalBtn').classList.toggle('hidden', isRej);
      }
    }

    // Access banner
    if (blocked) {
      banner.className = 'access-banner hidden';
      banner.innerHTML = '';
    } else if (isCloud() && !auth.user) {
      banner.className = 'access-banner';
      banner.innerHTML = `<div style="display:flex;flex-direction:column;gap:8px;width:100%;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <span><strong>Cloud Database Connected:</strong> Sign in to your portal or create a new account.</span>
          <div class="banner-portal-btns">
            <button type="button" class="btn btn-portal-admin btn-sm" data-open-portal="admin" data-open-mode="signin">Admin Login</button>
            <button type="button" class="btn btn-portal-faculty btn-sm" data-open-portal="faculty" data-open-mode="signin">Faculty Login</button>
            <button type="button" class="btn btn-portal-student btn-sm" data-open-portal="student" data-open-mode="signin">Student / CR Login</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding-top:6px;border-top:1px solid var(--border-subtle);">
          <span class="muted-meta" style="margin-right:auto;font-size:12px;">New to Easy Roll?</span>
          <button type="button" class="btn btn-secondary btn-sm" data-open-portal="faculty" data-open-mode="signup">Sign Up as Faculty</button>
          <button type="button" class="btn btn-secondary btn-sm" data-open-portal="student" data-open-mode="signup">Sign Up as Student / CR</button>
        </div>
      </div>`;
      banner.querySelectorAll('[data-open-portal]').forEach((btn) => {
        btn.addEventListener('click', () => openAuthModal(btn.dataset.openPortal, btn.dataset.openMode || 'signin'));
      });
    } else if (isCloud() && !isFaculty() && !auth.crCourseIds.length) {
      banner.className = 'access-banner readonly';
      banner.innerHTML = `<span><strong>Read-Only Mode:</strong> You are signed in as a Student/Viewer. Only <strong>Faculty</strong> and assigned <strong>Class CRs</strong> can modify attendance.</span>`;
    } else if (isCloud() && !isFaculty() && auth.crCourseIds.length) {
      const codes = auth.crCourseIds.map((id) => getCourse(id)?.code).filter(Boolean).join(', ');
      banner.className = 'access-banner';
      banner.innerHTML = `<span><strong>Class CR Access:</strong> You can take and edit attendance for <strong>${esc(codes || 'your assigned course(s)')}</strong>.</span>`;
    } else {
      banner.className = 'access-banner hidden';
      banner.innerHTML = '';
    }

    // Hide topbar quick Take Attendance button for read-only students
    const canTakeAny = !isCloud() || isFaculty() || auth.crCourseIds.length > 0;
    const quickTakeBtn = $('#quickTakeBtn');
    if (quickTakeBtn) quickTakeBtn.classList.toggle('hidden', !canTakeAny);

    // Show/hide top-level Faculty actions
    const addCourseBtn = $('#addCourseBtn');
    if (addCourseBtn) addCourseBtn.classList.toggle('hidden', !isFaculty());
    const manageCrsBtn = $('#manageCrsBtn');
    if (manageCrsBtn) manageCrsBtn.classList.toggle('hidden', !isFaculty());

    syncDepartmentControls();

    const courseOptions = state.courses.length
      ? state.courses
          .map((c) => `<option value="${esc(c.id)}">${esc(c.code)}${c.semester ? ' · ' + esc(c.semester) : ''} — ${esc(c.title)}</option>`)
          .join('')
      : '<option value="">No courses yet</option>';

    ['#globalCourseSelect', '#registerCourseSelect', '#reportCourseSelect'].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.innerHTML = courseOptions;
      if (state.activeCourseId && getCourse(state.activeCourseId)) {
        el.value = state.activeCourseId;
      }
    });
    syncVerifyCourseSelectors();

    // Sync Take Attendance Semester filter options (Sem 1-8 + any custom course semesters)
    const semSel = $('#takeSemesterSelect');
    if (semSel) {
      const baseSems = ['Sem 1', 'Sem 2', 'Sem 3', 'Sem 4', 'Sem 5', 'Sem 6', 'Sem 7', 'Sem 8'];
      const extraSems = state.courses.map((c) => (c.semester || '').trim()).filter((s) => s && !baseSems.includes(s));
      const allSems = [...baseSems, ...new Set(extraSems)];
      semSel.innerHTML = `<option value="all">All Semesters</option>` + allSems.map((s) => {
        const m = s.match(/^Sem\s+(\d+)$/i);
        return `<option value="${esc(s)}">${m ? 'Semester ' + m[1] : esc(s)}</option>`;
      }).join('');
      semSel.value = allSems.includes(takeSemesterFilter) ? takeSemesterFilter : 'all';
      takeSemesterFilter = semSel.value;
    }

    // Filter Take Attendance Subject dropdown by selected Department & Semester
    const takeCourses = state.courses.filter((c) => {
      if (takeDeptFilter !== 'all' && (c.department || '') !== takeDeptFilter) return false;
      if (takeSemesterFilter !== 'all' && (c.semester || '') !== takeSemesterFilter) return false;
      return true;
    });
    const takeEl = $('#takeCourseSelect');
    if (takeEl) {
      takeEl.innerHTML = takeCourses.length
        ? takeCourses.map((c) => `<option value="${esc(c.id)}">${esc(c.code)} — ${esc(c.title)}${c.semester ? ' (' + esc(c.semester) + ')' : ''}</option>`).join('')
        : '<option value="">No subjects for this filter</option>';
      if (draft.courseId && takeCourses.some((c) => c.id === draft.courseId)) {
        takeEl.value = draft.courseId;
      }
    }
  }

  function setActiveCourse(courseId) {
    if (!courseId || !getCourse(courseId)) return;
    state.activeCourseId = courseId;
    saveState(state);
    syncShellLabels();
    renderCurrentView();
  }

  function navigateTo(view) {
    if (!VIEW_META[view]) return;
    if (currentView === 'verify' && view !== 'verify') stopLiveCamera();
    currentView = view;
    $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
    $$('.view').forEach((sec) => sec.classList.toggle('active', sec.id === `view-${view}`));
    $('#pageTitle').textContent = VIEW_META[view].title;
    $('#pageSubtitle').textContent = VIEW_META[view].subtitle;
    $('#appShell').classList.remove('sidebar-open');
    window.scrollTo({ top: 0, behavior: 'instant' });
    renderCurrentView();
  }

  function renderCurrentView() {
    if (currentView === 'dashboard') renderDashboard();
    else if (currentView === 'take') renderTakeAttendance();
    else if (currentView === 'verify') renderVerifyView();
    else if (currentView === 'ai') renderAiView();
    else if (currentView === 'register') renderRegister();
    else if (currentView === 'courses') renderCoursesView();
    else if (currentView === 'faculty') renderFacultyView();
    else if (currentView === 'reports') renderReports();
    else if (currentView === 'settings') renderSettings();
  }

  // ================= Dashboard View =================
  function renderDashboard() {
    const today = getTodayISO();
    const todaySessions = state.sessions.filter((s) => s.date === today);

    // Total unique student enrollments across courses
    const totalEnrollments = state.courses.reduce((sum, c) => sum + getRoster(c.id).length, 0);

    // Today's average attendance rate
    let todayTotals = { P: 0, A: 0, L: 0, E: 0 };
    todaySessions.forEach((s) => {
      getRoster(s.courseId).forEach((st) => {
        const v = s.records?.[st.id];
        if (v && todayTotals[v] !== undefined) todayTotals[v] += 1;
      });
    });
    const todayRate = computeRateFromCounts(todayTotals);

    // Overall average attendance across all sessions
    let allTotals = { P: 0, A: 0, L: 0, E: 0 };
    state.sessions.forEach((s) => {
      getRoster(s.courseId).forEach((st) => {
        const v = s.records?.[st.id];
        if (v && allTotals[v] !== undefined) allTotals[v] += 1;
      });
    });
    const overallRate = computeRateFromCounts(allTotals);

    // Low attendance watchlist
    const watchlist = [];
    state.courses.forEach((course) => {
      const th = getCourseThreshold(course);
      const sessions = getCourseSessions(course.id);
      if (!sessions.length) return;
      getRoster(course.id).forEach((st) => {
        const stats = getStudentStats(course.id, st.id, sessions);
        if (stats.rate !== null && stats.rate < th) {
          watchlist.push({
            student: st,
            course,
            rate: stats.rate,
            threshold: th,
            attended: stats.P + stats.L,
            total: stats.P + stats.A + stats.L,
          });
        }
      });
    });
    watchlist.sort((a, b) => a.rate - b.rate);

    $('#dashboardKpis').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">Overall Attendance</span>
          <div class="kpi-icon green">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
          </div>
        </div>
        <div class="kpi-value">${overallRate !== null ? overallRate.toFixed(1) + '%' : '—'}</div>
        <div class="kpi-foot">${state.sessions.length} total sessions recorded</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">Today's Rate</span>
          <div class="kpi-icon indigo">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
          </div>
        </div>
        <div class="kpi-value">${todayRate !== null ? todayRate.toFixed(1) + '%' : 'Pending'}</div>
        <div class="kpi-foot">${todaySessions.length} session${todaySessions.length === 1 ? '' : 's'} taken today</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">Active Courses</span>
          <div class="kpi-icon amber">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>
          </div>
        </div>
        <div class="kpi-value">${state.courses.length}</div>
        <div class="kpi-foot">${totalEnrollments} total student enrollments</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">Below Threshold</span>
          <div class="kpi-icon rose">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
          </div>
        </div>
        <div class="kpi-value">${watchlist.length}</div>
        <div class="kpi-foot">Default minimum: ${state.settings.defaultThreshold}%</div>
      </div>
    `;

    renderTrendChart();

    // Course Breakdown bars
    const breakdownEl = $('#courseBreakdownList');
    if (!state.courses.length) {
      breakdownEl.innerHTML = `<div class="empty-state"><strong>No courses yet</strong>Add a course to see analytics.</div>`;
    } else {
      breakdownEl.innerHTML = state.courses
        .map((c) => {
          const rate = getCourseAvgRate(c.id);
          const th = getCourseThreshold(c);
          const sessions = getCourseSessions(c.id).length;
          const roster = getRoster(c.id).length;
          const color = rate === null ? 'var(--border-strong)' : rate >= th + 10 ? 'var(--present)' : rate >= th ? 'var(--late)' : 'var(--absent)';
          return `
            <div class="cbar-item">
              <div class="cbar-head">
                <span class="cbar-title">${esc(c.code)} — ${esc(c.title)}</span>
                <span class="cbar-val" style="color:${color}">${rate !== null ? rate.toFixed(1) + '%' : '—'}</span>
              </div>
              <div class="cbar-track">
                <div class="cbar-fill" style="width:${rate !== null ? Math.min(100, rate) : 0}%; background:${color}"></div>
              </div>
              <div class="cbar-meta">${roster} students · ${sessions} lectures · min ${th}%</div>
            </div>
          `;
        })
        .join('');
    }

    // Today's classes grid
    $('#todayDateLabel').textContent = `Classes for ${formatLongDate(today)}`;
    const schedGrid = $('#todayClassesGrid');
    const dashCourses = dashDeptFilter === 'all'
      ? state.courses
      : state.courses.filter((c) => (c.department || '') === dashDeptFilter);
    if (!dashCourses.length) {
      schedGrid.innerHTML = `<div class="empty-state"><strong>No courses found</strong>${state.courses.length ? 'No classes match this department filter.' : 'Go to Courses &amp; Students to create your first class.'}</div>`;
    } else {
      schedGrid.innerHTML = dashCourses
        .map((c) => {
          const taken = state.sessions.find((s) => s.courseId === c.id && s.date === today);
          const rosterCount = getRoster(c.id).length;
          const badge = taken
            ? `<span class="badge badge-success">Taken today</span>`
            : `<span class="badge badge-neutral">Pending</span>`;
          const takenInfo = taken ? (() => {
            const ct = getSessionCounts(taken);
            return `${ct.P}P · ${ct.A}A · ${ct.L}L${ct.rate !== null ? ` (${ct.rate}%)` : ''}`;
          })() : `${rosterCount} students enrolled`;
          return `
            <div class="sched-card">
              <div class="sched-top">
                <span class="sched-code">${esc(c.code)}${c.semester ? ' · ' + esc(c.semester) : ''}</span>
                ${badge}
              </div>
              <div class="sched-title">${esc(c.title)}</div>
              <div class="sched-meta">
                <div>${esc(c.facultyName || state.settings.instructor || 'Faculty unassigned')}</div>
                <div>${esc(c.schedule || 'Schedule unset')} · ${esc(c.room || 'Room unset')}</div>
              </div>
              <div class="sched-actions">
                <span class="muted-meta">${esc(takenInfo)}</span>
                <button class="btn ${canEditAttendance(c.id) && !taken ? 'btn-primary' : 'btn-secondary'} btn-sm" data-take-course="${esc(c.id)}">
                  ${canEditAttendance(c.id) ? (taken ? 'Edit' : 'Take Roll') : 'View'}
                </button>
              </div>
            </div>
          `;
        })
        .join('');
    }

    // Watchlist
    $('#watchlistSubtitle').textContent = `Students currently below their course threshold`;
    $('#watchlistCountBadge').textContent = watchlist.length;
    const watchEl = $('#watchlistContainer');
    if (!watchlist.length) {
      watchEl.innerHTML = `<div class="empty-state"><strong>All clear!</strong>No students are currently below their attendance threshold.</div>`;
    } else {
      watchEl.innerHTML = watchlist
        .slice(0, 12)
        .map(
          (w) => `
          <div class="watch-item">
            <div>
              <div class="watch-name">${esc(w.student.name)}</div>
              <div class="watch-meta">${esc(w.student.roll)} · ${esc(w.course.code)} · ${w.attended}/${w.total} classes</div>
            </div>
            <div class="watch-pct">${w.rate.toFixed(1)}%</div>
          </div>
        `
        )
        .join('');
    }
  }

  function renderTrendChart() {
    const container = $('#trendChartContainer');
    let points = [];

    if (trendScope === 'active' && state.activeCourseId) {
      const sessions = getCourseSessions(state.activeCourseId).slice(-12);
      points = sessions.map((s) => {
        const c = getSessionCounts(s);
        return { label: formatShortDate(s.date), value: c.rate, detail: s.topic || s.slot };
      }).filter((p) => p.value !== null);
    } else {
      // Group across all courses by date
      const byDate = {};
      state.sessions.forEach((s) => {
        if (!byDate[s.date]) byDate[s.date] = { P: 0, A: 0, L: 0, E: 0, count: 0 };
        byDate[s.date].count += 1;
        getRoster(s.courseId).forEach((st) => {
          const v = s.records?.[st.id];
          if (v && byDate[s.date][v] !== undefined) byDate[s.date][v] += 1;
        });
      });
      points = Object.keys(byDate)
        .sort()
        .slice(-12)
        .map((date) => ({
          label: formatShortDate(date),
          value: computeRateFromCounts(byDate[date]),
          detail: `${byDate[date].count} session(s)`,
        }))
        .filter((p) => p.value !== null);
    }

    if (points.length < 2) {
      container.innerHTML = `<div class="chart-empty">Record at least 2 attendance sessions to display the trend chart.</div>`;
      return;
    }

    const W = 720;
    const H = 220;
    const padL = 42;
    const padR = 20;
    const padT = 18;
    const padB = 34;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const minY = Math.max(0, Math.min(50, Math.floor((Math.min(...points.map((p) => p.value)) - 8) / 10) * 10));
    const maxY = 100;
    const xPos = (i) => padL + (i / (points.length - 1)) * innerW;
    const yPos = (v) => padT + ((maxY - v) / (maxY - minY)) * innerH;

    const linePts = points.map((p, i) => `${xPos(i).toFixed(1)},${yPos(p.value).toFixed(1)}`).join(' ');
    const areaPts = `${xPos(0).toFixed(1)},${(H - padB).toFixed(1)} ${linePts} ${xPos(points.length - 1).toFixed(1)},${(H - padB).toFixed(1)}`;

    const yTicks = [minY, Math.round((minY + 100) / 2), 75, 100]
      .filter((v, i, arr) => arr.indexOf(v) === i && v >= minY && v <= 100)
      .sort((a, b) => a - b);

    const gridSvg = yTicks
      .map((t) => {
        const y = yPos(t).toFixed(1);
        const isTh = t === Number(state.settings.defaultThreshold || 75);
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isTh ? 'var(--absent)' : 'var(--border-subtle)'}" stroke-width="1" ${isTh ? 'stroke-dasharray="4 4" opacity="0.55"' : ''} />
          <text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="11" fill="${isTh ? 'var(--absent)' : 'var(--text-muted)'}">${t}%</text>
        `;
      })
      .join('');

    const labelsSvg = points
      .map((p, i) => {
        if (points.length > 8 && i % 2 === 1 && i !== points.length - 1) return '';
        return `<text x="${xPos(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">${esc(p.label)}</text>`;
      })
      .join('');

    const dotsSvg = points
      .map(
        (p, i) => `
        <g>
          <circle cx="${xPos(i).toFixed(1)}" cy="${yPos(p.value).toFixed(1)}" r="4.5" fill="var(--bg-surface)" stroke="var(--accent)" stroke-width="2.5">
            <title>${esc(p.label)}: ${p.value.toFixed(1)}% (${esc(p.detail)})</title>
          </circle>
        </g>
      `
      )
      .join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Attendance trend line chart">
        <defs>
          <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.22" />
            <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${gridSvg}
        <polygon points="${areaPts}" fill="url(#trendGrad)" />
        <polyline fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" points="${linePts}" />
        ${dotsSvg}
        ${labelsSvg}
      </svg>
    `;
  }

  // ================= Take Attendance View =================
  function loadSessionIntoDraft(courseId, date, slot) {
    const course = getCourse(courseId);
    draft.courseId = course ? course.id : null;
    draft.date = date || getTodayISO();
    draft.slot = slot || course?.defaultSlot || 'Lecture 1 (09:00)';
    draft.activeRowIdx = 0;

    const existing = state.sessions.find(
      (s) => s.courseId === draft.courseId && s.date === draft.date && s.slot === draft.slot
    );

    if (existing) {
      draft.existingSessionId = existing.id;
      draft.topic = existing.topic || '';
      draft.records = { ...(existing.records || {}) };
      draft.notes = { ...(existing.notes || {}) };
    } else {
      draft.existingSessionId = null;
      draft.topic = '';
      draft.records = {};
      draft.notes = {};
    }
    draft.dirty = false;
  }

  // ================= Main Attendance (Day Attendance — separate from subject-wise) =================
  function normalizeRollKey(roll, name) {
    return String(roll || name || '').trim().toLowerCase();
  }

  function getDailyPoolRoster(dept, sem) {
    const map = new Map();
    // 1. Include Admin's Master Student Directory (department-wise) first
    (state.studentDirectory || []).forEach((st) => {
      if (dept && dept !== 'all' && (st.department || '') !== dept) return;
      if (sem && sem !== 'all' && (st.semester || '') !== sem) return;
      const key = normalizeRollKey(st.roll, st.name);
      if (!key || map.has(key)) return;
      map.set(key, {
        id: key,
        roll: st.roll,
        name: st.name,
        email: st.email || '',
        year: st.semester || '',
        department: st.department || '',
        gender: st.gender || '',
        caste: st.caste || '',
      });
    });
    // 2. Also include enrolled students from matching subjects
    const matchingCourses = state.courses.filter((c) => {
      if (dept && dept !== 'all' && (c.department || '') !== dept) return false;
      if (sem && sem !== 'all' && (c.semester || '') !== sem) return false;
      return true;
    });
    matchingCourses.forEach((c) => {
      getRoster(c.id).forEach((st) => {
        const key = normalizeRollKey(st.roll, st.name);
        if (!key || map.has(key)) return;
        map.set(key, {
          id: key, // rollKey used as stable daily record key
          roll: st.roll,
          name: st.name,
          email: st.email || '',
          year: st.year || c.semester || '',
          department: c.department || '',
        });
      });
    });
    return Array.from(map.values()).sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));
  }

  function getDailyRecordsFiltered(dept, sem) {
    return (state.dailyAttendance || [])
      .filter((d) => {
        if (dept && dept !== 'all' && (d.department || '') !== dept) return false;
        if (sem && sem !== 'all' && (d.semester || '') !== sem) return false;
        return true;
      })
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  function getDailyStudentStats(rollKey, dept, sem) {
    const entries = getDailyRecordsFiltered(dept, sem);
    const counts = { P: 0, A: 0, L: 0, E: 0, U: 0 };
    entries.forEach((d) => {
      const st = d.records?.[rollKey] || 'U';
      if (counts[st] !== undefined) counts[st] += 1;
    });
    const rate = computeRateFromCounts(counts);
    return { ...counts, totalDays: entries.length, rate };
  }

  function canEditDaily(dept, sem) {
    if (!isCloud()) return true;
    if (isFaculty()) return true;
    if (!auth.crCourseIds.length) return false;
    return auth.crCourseIds.some((cid) => {
      const c = getCourse(cid);
      if (!c) return false;
      const dOk = !dept || dept === 'all' || !c.department || c.department === dept;
      const sOk = !sem || sem === 'all' || !c.semester || c.semester === sem;
      return dOk && sOk;
    });
  }

  function loadDailyIntoDraft(date, dept, sem) {
    const dKey = dept && dept !== 'all' ? dept : '';
    const sKey = sem && sem !== 'all' ? sem : '';
    const existing = (state.dailyAttendance || []).find(
      (x) => x.date === date && (x.department || '') === dKey && (x.semester || '') === sKey
    );
    draft.date = date || getTodayISO();
    draft.activeRowIdx = 0;
    if (existing) {
      draft.existingSessionId = existing.id;
      draft.topic = existing.notesHeader || '';
      draft.records = { ...(existing.records || {}) };
      draft.notes = { ...(existing.notes || {}) };
    } else {
      draft.existingSessionId = null;
      draft.topic = '';
      draft.records = {};
      draft.notes = {};
    }
    draft.dirty = false;
  }

  function getFilteredDraftStudents() {
    const q = draft.search.trim().toLowerCase();
    const isMain = takeMode === 'main';
    let roster = [];
    let sessions = [];
    if (isMain) {
      roster = getDailyPoolRoster(takeDeptFilter, takeSemesterFilter);
    } else {
      if (!draft.courseId) return [];
      roster = getRoster(draft.courseId);
      sessions = getCourseSessions(draft.courseId);
    }

    const list = roster
      .map((st) => {
        const mark = draft.records[st.id] || 'U';
        const stats = isMain
          ? getDailyStudentStats(st.id, takeDeptFilter, takeSemesterFilter)
          : getStudentStats(draft.courseId, st.id, sessions);
        return { student: st, mark, stats };
      })
      .filter((item) => {
        if (draft.filter !== 'all' && item.mark !== draft.filter) return false;
        if (q) {
          return (
            item.student.name.toLowerCase().includes(q) ||
            item.student.roll.toLowerCase().includes(q)
          );
        }
        return true;
      });

    list.sort((a, b) => {
      if (draft.sort === 'name') return a.student.name.localeCompare(b.student.name);
      if (draft.sort === 'rate-asc') return (a.stats.rate ?? -1) - (b.stats.rate ?? -1);
      if (draft.sort === 'rate-desc') return (b.stats.rate ?? -1) - (a.stats.rate ?? -1);
      return a.student.roll.localeCompare(b.student.roll, undefined, { numeric: true });
    });

    return list;
  }

  function renderTakeAttendance() {
    const isMain = takeMode === 'main';
    $$('#takeModeToggle .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.takeMode === takeMode));
    $('#takeSubjectField')?.classList.toggle('hidden', isMain);
    $('#takeSlotField')?.classList.toggle('hidden', isMain);
    const topicLbl = $('#takeTopicLabel');
    if (topicLbl) topicLbl.textContent = isMain ? 'Day Note / Remarks' : 'Lecture Topic / Notes';
    const topicInp = $('#takeTopicInput');
    if (topicInp) topicInp.placeholder = isMain ? 'e.g., Assembly / Main Campus Roll' : "e.g., Dijkstra's Algorithm";
    $('#takeModeHint').textContent = isMain
      ? 'Main Attendance (Day) marks daily campus presence separately from subject-wise %.'
      : 'Subject-wise attendance and Main Attendance (Day) are stored & calculated separately.';

    if (isMain) {
      $('#takeDateInput').value = draft.date;
      $('#takeTopicInput').value = draft.topic;
      const scopeLabel = [
        takeDeptFilter !== 'all' ? takeDeptFilter : 'All Departments',
        takeSemesterFilter !== 'all' ? takeSemesterFilter : 'All Semesters',
      ].join(' · ');
      const canEdit = canEditDaily(takeDeptFilter, takeSemesterFilter);
      ['#takeTopicInput', '#markAllPresentBtn', '#markAllAbsentBtn', '#focusRollCallBtn', '#clearMarksBtn', '#saveSessionBtn'].forEach((sel) => {
        const el = $(sel);
        if (el) el.disabled = !canEdit;
      });
      ['#markAllPresentBtn', '#markAllAbsentBtn', '#focusRollCallBtn', '#clearMarksBtn', '#saveSessionBtn'].forEach((sel) => {
        $(sel)?.classList.toggle('hidden', !canEdit);
      });
      const banner = $('#sessionStatusBanner');
      if (!canEdit) {
        banner.className = 'session-status-banner new';
        banner.innerHTML = `<span><strong>Read-only view:</strong> Only <strong>Faculty</strong>, <strong>Admin</strong>, or an assigned <strong>Class CR</strong> can save Main Attendance (Day).</span><span>${esc(formatLongDate(draft.date))}</span>`;
        $('#saveSessionLabel').textContent = 'View Only';
      } else if (draft.existingSessionId) {
        banner.className = 'session-status-banner existing';
        banner.innerHTML = `<span><strong>Editing Main Attendance (Day):</strong> ${esc(scopeLabel)} on ${esc(formatLongDate(draft.date))}</span><span>Calculated separately from subjects</span>`;
        $('#saveSessionLabel').textContent = 'Update Day Attendance';
      } else {
        banner.className = 'session-status-banner new';
        banner.innerHTML = `<span><strong>New Main Attendance (Day):</strong> ${esc(scopeLabel)} on ${esc(formatLongDate(draft.date))}</span><span>Saved separately from subject-wise %</span>`;
        $('#saveSessionLabel').textContent = 'Save Day Attendance';
      }
      renderTakeRows();
      updateTallyBar();
      return;
    }

    if ((!draft.courseId || !getCourse(draft.courseId)) && takeDeptFilter === 'all') {
      draft.courseId = state.courses[0]?.id || null;
      if (draft.courseId) {
        loadSessionIntoDraft(draft.courseId, draft.date, state.courses[0].defaultSlot);
      }
    }

    const course = getCourse(draft.courseId);
    if (!course) {
      const hasFilter = takeDeptFilter !== 'all' || takeSemesterFilter !== 'all';
      const filterDesc = [
        takeDeptFilter !== 'all' ? `<strong>${esc(takeDeptFilter)}</strong>` : '',
        takeSemesterFilter !== 'all' ? `<strong>${esc(takeSemesterFilter)}</strong>` : '',
      ].filter(Boolean).join(' · ');
      $('#sessionStatusBanner').className = 'session-status-banner new';
      $('#sessionStatusBanner').innerHTML = hasFilter
        ? `<span>No subjects found for ${filterDesc}. Pick another Department/Semester or create a subject.</span>`
        : '<span>No subjects found. Create a subject first under <strong>Courses &amp; Students</strong>.</span>';
      $('#takeAttendanceBody').innerHTML = '';
      $('#takeEmptyState').classList.remove('hidden');
      $('#takeEmptyState').innerHTML = hasFilter
        ? '<strong>No subjects match this filter</strong>Switch the Department or Semester dropdown, or add a subject under Courses &amp; Students.'
        : '<strong>No subject selected</strong>Add a subject to start taking classroom attendance.';
      updateTallyBar();
      return;
    }

    $('#takeCourseSelect').value = draft.courseId;
    $('#takeDateInput').value = draft.date;
    // Ensure custom slot option exists
    const slotSel = $('#takeSlotSelect');
    if (!Array.from(slotSel.options).some((o) => o.value === draft.slot)) {
      const opt = document.createElement('option');
      opt.value = draft.slot;
      opt.textContent = draft.slot;
      slotSel.appendChild(opt);
    }
    slotSel.value = draft.slot;
    $('#takeTopicInput').value = draft.topic;

    const canEdit = canEditAttendance(course.id);
    $('#takeTopicInput').disabled = !canEdit;
    $('#markAllPresentBtn').disabled = !canEdit;
    $('#markAllAbsentBtn').disabled = !canEdit;
    $('#focusRollCallBtn').disabled = !canEdit;
    $('#clearMarksBtn').disabled = !canEdit;
    $('#saveSessionBtn').disabled = !canEdit;
    ['#markAllPresentBtn', '#markAllAbsentBtn', '#focusRollCallBtn', '#clearMarksBtn', '#saveSessionBtn'].forEach((sel) => {
      $(sel)?.classList.toggle('hidden', !canEdit);
    });

    const banner = $('#sessionStatusBanner');
    if (!canEdit) {
      banner.className = 'session-status-banner new';
      banner.innerHTML = `<span><strong>Read-only view:</strong> Only <strong>Faculty</strong> or a <strong>Class CR</strong> assigned to ${esc(course.code)} can edit attendance here.</span><span>${esc(formatLongDate(draft.date))}</span>`;
      $('#saveSessionLabel').textContent = 'View Only';
    } else if (draft.existingSessionId) {
      banner.className = 'session-status-banner existing';
      banner.innerHTML = `<span><strong>Editing saved session:</strong> ${esc(course.code)} on ${esc(formatLongDate(draft.date))} (${esc(draft.slot)})</span><span>Changes update the existing record on save</span>`;
      $('#saveSessionLabel').textContent = 'Update Session';
    } else {
      banner.className = 'session-status-banner new';
      banner.innerHTML = `<span><strong>New session:</strong> ${esc(course.code)} — ${esc(course.title)} on ${esc(formatLongDate(draft.date))}</span><span>Room: ${esc(course.room || 'Unassigned')}</span>`;
      $('#saveSessionLabel').textContent = 'Save Attendance';
    }

    renderTakeRows();
    updateTallyBar();
  }

  function renderTakeRows() {
    const isMain = takeMode === 'main';
    const course = isMain ? null : getCourse(draft.courseId);
    const th = isMain ? (state.settings.defaultThreshold || 75) : getCourseThreshold(course);
    const list = getFilteredDraftStudents();
    const tbody = $('#takeAttendanceBody');
    const empty = $('#takeEmptyState');

    if (!list.length) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      const rawRosterLen = isMain
        ? getDailyPoolRoster(takeDeptFilter, takeSemesterFilter).length
        : getRoster(draft.courseId).length;
      empty.innerHTML = rawRosterLen
        ? '<strong>No matching students</strong>Try clearing your search or status filter.'
        : isMain
          ? '<strong>No students in this Department / Semester</strong>Add students under Courses &amp; Students to take Main Attendance (Day).'
          : '<strong>Empty roster</strong>Add students to this course under Courses &amp; Students.';
      return;
    }

    empty.classList.add('hidden');
    if (draft.activeRowIdx >= list.length) draft.activeRowIdx = list.length - 1;
    if (draft.activeRowIdx < 0) draft.activeRowIdx = 0;

    const canEdit = isMain ? canEditDaily(takeDeptFilter, takeSemesterFilter) : canEditAttendance(draft.courseId);
    const disAttr = canEdit ? '' : 'disabled';

    tbody.innerHTML = list
      .map((item, idx) => {
        const { student, mark, stats } = item;
        const rCls = rateClass(stats.rate, th);
        const note = draft.notes[student.id] || '';
        const isActive = idx === draft.activeRowIdx;
        return `
          <tr data-row-idx="${idx}" data-student-id="${esc(student.id)}" class="${isActive ? 'active-row' : ''}">
            <td class="col-roll">${esc(student.roll)}</td>
            <td>
              <div class="student-cell">
                <div class="avatar">${esc(initials(student.name))}</div>
                <div>
                  <div class="student-name">${esc(student.name)}</div>
                  <div class="student-sub">${esc(student.year || student.email || '')}</div>
                </div>
              </div>
            </td>
            <td class="col-rate">
              <span class="rate-pill ${rCls}">${stats.rate !== null ? stats.rate.toFixed(0) + '%' : '—'}</span>
            </td>
            <td class="col-status">
              <div class="status-group" role="group" aria-label="Status for ${esc(student.name)}">
                <button type="button" ${disAttr} class="status-btn P ${mark === 'P' ? 'selected' : ''}" data-set-status="P" data-sid="${esc(student.id)}">Present</button>
                <button type="button" ${disAttr} class="status-btn A ${mark === 'A' ? 'selected' : ''}" data-set-status="A" data-sid="${esc(student.id)}">Absent</button>
                <button type="button" ${disAttr} class="status-btn L ${mark === 'L' ? 'selected' : ''}" data-set-status="L" data-sid="${esc(student.id)}">Late</button>
                <button type="button" ${disAttr} class="status-btn E ${mark === 'E' ? 'selected' : ''}" data-set-status="E" data-sid="${esc(student.id)}">Excused</button>
              </div>
            </td>
            <td class="col-note">
              <input type="text" ${disAttr} class="note-input" data-note-sid="${esc(student.id)}" value="${esc(note)}" placeholder="${canEdit ? 'Add remark...' : '—'}" />
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function updateTallyBar() {
    const roster = takeMode === 'main'
      ? getDailyPoolRoster(takeDeptFilter, takeSemesterFilter)
      : (draft.courseId ? getRoster(draft.courseId) : []);
    const counts = { P: 0, A: 0, L: 0, E: 0, U: 0 };
    roster.forEach((st) => {
      const m = draft.records[st.id] || 'U';
      counts[m] = (counts[m] || 0) + 1;
    });
    const rate = computeRateFromCounts(counts);

    $('#tallyP').textContent = counts.P;
    $('#tallyA').textContent = counts.A;
    $('#tallyL').textContent = counts.L;
    $('#tallyE').textContent = counts.E;
    $('#tallyU').textContent = counts.U;
    $('#tallyRate').textContent = rate !== null ? `${rate.toFixed(1)}%` : '—';
    $('#unsavedIndicator').classList.toggle('hidden', !draft.dirty);
  }

  function setStudentMark(studentId, status, advanceRow = false) {
    const allowed = takeMode === 'main' ? canEditDaily(takeDeptFilter, takeSemesterFilter) : canEditAttendance(draft.courseId);
    if (!allowed) {
      toast('Read-only access.', 'error');
      return;
    }
    if (draft.records[studentId] === status && !advanceRow) {
      delete draft.records[studentId];
    } else {
      draft.records[studentId] = status;
    }
    draft.dirty = true;
    if (advanceRow) {
      const list = getFilteredDraftStudents();
      if (draft.activeRowIdx < list.length - 1) draft.activeRowIdx += 1;
    }
    renderTakeRows();
    updateTallyBar();
  }

  async function saveCurrentSession() {
    if (takeMode === 'main') {
      if (!canEditDaily(takeDeptFilter, takeSemesterFilter)) {
        toast('Only Faculty, Admin, or an assigned Class CR can save Main Attendance (Day).', 'error');
        return;
      }
      const roster = getDailyPoolRoster(takeDeptFilter, takeSemesterFilter);
      if (!roster.length) {
        toast('No students found for this Department / Semester yet.', 'error');
        return;
      }
      const dKey = takeDeptFilter !== 'all' ? takeDeptFilter : '';
      const sKey = takeSemesterFilter !== 'all' ? takeSemesterFilter : '';
      const cleanNotes = {};
      Object.entries(draft.notes).forEach(([k, v]) => {
        if (String(v).trim()) cleanNotes[k] = String(v).trim();
      });
      const studentsMeta = {};
      roster.forEach((st) => {
        studentsMeta[st.id] = { roll: st.roll, name: st.name, department: st.department || '', semester: st.year || '' };
      });
      const existingIdx = (state.dailyAttendance || []).findIndex(
        (x) => x.date === draft.date && (x.department || '') === dKey && (x.semester || '') === sKey
      );
      const entry = {
        id: existingIdx !== -1 ? state.dailyAttendance[existingIdx].id : createId('day'),
        department: dKey,
        semester: sKey,
        date: draft.date,
        notesHeader: draft.topic.trim(),
        records: { ...draft.records },
        notes: cleanNotes,
        studentsMeta,
        updatedAt: new Date().toISOString(),
      };
      if (isCloud()) {
        try {
          $('#saveSessionBtn').disabled = true;
          await backend.upsertDailyAttendance(entry, auth.user?.id);
        } catch (err) {
          $('#saveSessionBtn').disabled = false;
          toast(`Cloud save failed: ${err.message || err}`, 'error');
          return;
        }
      }
      if (existingIdx !== -1) state.dailyAttendance[existingIdx] = entry;
      else state.dailyAttendance.push(entry);
      draft.existingSessionId = entry.id;
      draft.dirty = false;
      saveState(state);
      renderTakeAttendance();
      toast(`Saved Main Attendance (Day) for ${formatShortDate(draft.date)}${isCloud() ? ' to cloud' : ''}.`, 'success');
      return;
    }

    if (!draft.courseId) {
      toast('Please select a course first.', 'error');
      return;
    }
    if (!canEditAttendance(draft.courseId)) {
      toast('Only Faculty or an assigned Class CR can save attendance for this course.', 'error');
      return;
    }
    // Auto-enroll any directory students marked in this session so Supabase/local IDs stay consistent
    const pendingDir = getRoster(draft.courseId).filter((s) => s.fromDirectory);
    if (pendingDir.length) {
      try {
        const added = await syncDirectoryToCourse(getCourse(draft.courseId));
        if (added > 0) {
          // Remap draft.records & draft.notes from dir id -> enrolled stu id
          const enrolledNow = getEnrolledRoster(draft.courseId);
          pendingDir.forEach((ds) => {
            const match = enrolledNow.find((e) => (e.roll || '').toLowerCase() === (ds.roll || '').toLowerCase());
            if (!match) return;
            if (draft.records[ds.id] !== undefined) {
              draft.records[match.id] = draft.records[ds.id];
              delete draft.records[ds.id];
            }
            if (draft.notes[ds.id] !== undefined) {
              draft.notes[match.id] = draft.notes[ds.id];
              delete draft.notes[ds.id];
            }
          });
          saveState(state);
        }
      } catch (err) {
        toast(`Could not sync directory students to course: ${err.message || err}`, 'error');
        return;
      }
    }

    const roster = getRoster(draft.courseId);
    if (!roster.length) {
      toast('Add students to this course before saving attendance.', 'error');
      return;
    }

    const cleanNotes = {};
    Object.entries(draft.notes).forEach(([k, v]) => {
      if (String(v).trim()) cleanNotes[k] = String(v).trim();
    });

    let targetSession;
    const isUpdate = Boolean(draft.existingSessionId);
    if (isUpdate) {
      const idx = state.sessions.findIndex((s) => s.id === draft.existingSessionId);
      if (idx !== -1) {
        targetSession = {
          ...state.sessions[idx],
          topic: draft.topic.trim(),
          records: { ...draft.records },
          notes: cleanNotes,
          updatedAt: new Date().toISOString(),
        };
      }
    }
    if (!targetSession) {
      targetSession = {
        id: createId('ses'),
        courseId: draft.courseId,
        date: draft.date,
        slot: draft.slot,
        topic: draft.topic.trim(),
        records: { ...draft.records },
        notes: cleanNotes,
        updatedAt: new Date().toISOString(),
      };
    }

    if (isCloud()) {
      try {
        $('#saveSessionBtn').disabled = true;
        await backend.upsertSession(targetSession, auth.user?.id);
      } catch (err) {
        $('#saveSessionBtn').disabled = false;
        toast(`Cloud save failed: ${err.message || err}`, 'error');
        return;
      }
    }

    if (isUpdate) {
      const idx = state.sessions.findIndex((s) => s.id === draft.existingSessionId);
      if (idx !== -1) state.sessions[idx] = targetSession;
    } else {
      state.sessions.push(targetSession);
      draft.existingSessionId = targetSession.id;
    }

    draft.dirty = false;
    state.activeCourseId = draft.courseId;
    saveState(state);
    renderTakeAttendance();
    toast(`Saved attendance for ${getCourse(draft.courseId).code} (${formatShortDate(draft.date)})${isCloud() ? ' to cloud' : ''}.`, 'success');
  }

  // Focus Roll-Call Mode Modal
  function openFocusMode() {
    const list = getFilteredDraftStudents();
    if (!list.length) {
      toast('No students available for roll-call mode.', 'error');
      return;
    }
    focusIndex = draft.activeRowIdx < list.length ? draft.activeRowIdx : 0;
    $('#focusModal').classList.remove('hidden');
    renderFocusCard();
  }

  function renderFocusCard() {
    const list = getFilteredDraftStudents();
    if (!list.length) return;
    if (focusIndex >= list.length) focusIndex = list.length - 1;
    if (focusIndex < 0) focusIndex = 0;

    const item = list[focusIndex];
    const mark = draft.records[item.student.id] || 'U';
    $('#focusMetaText').textContent = `Student ${focusIndex + 1} of ${list.length}`;
    $('#focusProgressFill').style.width = `${((focusIndex + 1) / list.length) * 100}%`;
    $('#focusRoll').textContent = item.student.roll;
    $('#focusName').textContent = item.student.name;
    $('#focusStats').textContent =
      item.stats.rate !== null
        ? `Overall attendance: ${item.stats.rate.toFixed(1)}% (${item.stats.P + item.stats.L}/${item.stats.P + item.stats.A + item.stats.L})`
        : 'No previous attendance recorded';

    $$('.focus-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.status === mark);
    });
  }

  function markInFocusMode(status) {
    const list = getFilteredDraftStudents();
    if (!list.length) return;
    const sid = list[focusIndex].student.id;
    draft.records[sid] = status;
    draft.dirty = true;
    renderTakeRows();
    updateTallyBar();

    if (focusIndex < list.length - 1) {
      focusIndex += 1;
      renderFocusCard();
    } else {
      renderFocusCard();
      $('#focusModal').classList.add('hidden');
      toast('Roll-call finished! Click Save Attendance to persist.', 'success');
    }
  }

  // ================= Google AI Oversight View =================
  function computeRecoveryClasses(num, den, thresholdPct) {
    const t = Number(thresholdPct) / 100;
    if (t <= 0 || t >= 1 || den === 0) return 0;
    const needed = Math.ceil((t * den - num) / (1 - t));
    return needed > 0 ? needed : 0;
  }

  function computeAiAuditSnapshot(targetDate, deptFilter) {
    const courses = state.courses.filter((c) => deptFilter === 'all' || (c.department || '') === deptFilter);
    const courseIds = new Set(courses.map((c) => c.id));
    const lateW = Number(state.settings.lateWeight ?? 1);
    const excusedPolicy = state.settings.excusedPolicy || 'exclude';

    const threats = [];
    const warnings = [];
    const streaks = [];

    courses.forEach((course) => {
      const th = getCourseThreshold(course);
      const sessions = getCourseSessions(course.id).sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot));
      const roster = getRoster(course.id);

      roster.forEach((st) => {
        const stats = getStudentStats(course.id, st.id, sessions);
        if (stats.rate !== null) {
          let num = stats.P + stats.L * lateW;
          let den = stats.P + stats.A + stats.L;
          if (excusedPolicy === 'present') { num += stats.E; den += stats.E; }
          const recover = computeRecoveryClasses(num, den, th);
          const item = {
            roll: st.roll,
            name: st.name,
            courseCode: course.code,
            courseTitle: course.title,
            department: course.department || '',
            semester: course.semester || '',
            threshold: th,
            rate: stats.rate,
            present: stats.P + stats.L,
            absent: stats.A,
            total: den,
            recoverClasses: recover,
            severity: stats.rate < 60 ? 'critical' : stats.rate < th ? 'shortage' : 'warning',
          };
          if (stats.rate < th) threats.push(item);
          else if (stats.rate < th + 10) warnings.push(item);
        }

        // Consecutive absence streak ending at latest marked session
        let streak = 0;
        for (let i = sessions.length - 1; i >= 0; i--) {
          const val = sessions[i].records?.[st.id];
          if (val === 'A') streak += 1;
          else if (val === 'P' || val === 'L' || val === 'E') break;
        }
        if (streak >= 2) {
          streaks.push({
            roll: st.roll,
            name: st.name,
            courseCode: course.code,
            courseTitle: course.title,
            semester: course.semester || '',
            streak,
          });
        }
      });
    });

    threats.sort((a, b) => a.rate - b.rate);
    warnings.sort((a, b) => a.rate - b.rate);
    streaks.sort((a, b) => b.streak - a.streak);

    // Cross-check on-campus presence (main/first attendance of the day OR GPS verified check-in) vs Absent on same date
    const byRoll = {};
    const ensureRoll = (roll, name, dept, sem) => {
      const key = String(roll || name).trim().toLowerCase();
      if (!byRoll[key]) {
        byRoll[key] = { roll, name, department: dept || '', semester: sem || '', presentIn: [], absentIn: [], gpsOnCampus: false };
      }
      return byRoll[key];
    };

    // Include Main Attendance (Day) on targetDate — strongest campus-presence signal!
    (state.dailyAttendance || [])
      .filter((d) => d.date === targetDate && (deptFilter === 'all' || !d.department || d.department === deptFilter))
      .forEach((d) => {
        Object.entries(d.records || {}).forEach(([rollKey, val]) => {
          if (val === 'P' || val === 'L') {
            const meta = d.studentsMeta?.[rollKey] || {};
            const entry = ensureRoll(meta.roll || rollKey, meta.name || rollKey, d.department || meta.department, d.semester || meta.semester);
            entry.mainDayPresent = true;
            entry.presentIn.push(`Main Attendance (Day)${d.semester ? ' · ' + d.semester : ''}`);
          }
        });
      });

    const daySessions = state.sessions
      .filter((s) => s.date === targetDate && courseIds.has(s.courseId))
      .sort((a, b) => (a.slot || '').localeCompare(b.slot || ''));

    daySessions.forEach((sess, idx) => {
      const c = getCourse(sess.courseId);
      if (!c) return;
      const roster = getRoster(c.id);
      const label = `${c.code} (${sess.slot || 'Period'})`;
      roster.forEach((st) => {
        const val = sess.records?.[st.id];
        if (val === 'P' || val === 'L') {
          const entry = ensureRoll(st.roll, st.name, c.department, c.semester);
          entry.presentIn.push(idx === 0 && !entry.mainDayPresent ? `${label} · First Period` : label);
        } else if (val === 'A') {
          const entry = ensureRoll(st.roll, st.name, c.department, c.semester);
          entry.absentIn.push(label);
        }
      });
    });

    // Include GPS-verified check-ins on targetDate (if loaded or stored locally)
    (aiLastGpsProofs || []).forEach((sub) => {
      const subDate = String(sub.created_at || sub.createdAt || '').slice(0, 10);
      if (subDate !== targetDate) return;
      if (sub.within_geofence || sub.withinGeofence || sub.status === 'approved') {
        const c = getCourse(sub.course_id || sub.courseId);
        if (c && !courseIds.has(c.id)) return;
        const entry = ensureRoll(sub.student_roll || sub.studentRoll, sub.student_name || sub.studentName, c?.department, c?.semester);
        entry.gpsOnCampus = true;
        entry.presentIn.push(`GPS Campus Check-In${c ? ' (' + c.code + ')' : ''}`);
      }
    });

    const bunkAlerts = Object.values(byRoll).filter((e) => e.presentIn.length > 0 && e.absentIn.length > 0);
    const campusPresentCount = Object.values(byRoll).filter((e) => e.presentIn.length > 0).length;

    return {
      date: targetDate,
      department: deptFilter,
      institution: state.settings.institution || 'NIELIT',
      totalCourses: courses.length,
      sessionsToday: daySessions.length,
      campusPresentCount,
      threats,
      warnings,
      streaks,
      bunkAlerts,
    };
  }

  function formatSafeAiMarkdown(text) {
    const lines = esc(String(text || '')).split(/\r?\n/);
    let html = '';
    let inList = false;
    lines.forEach((raw) => {
      const line = raw.trim();
      if (!line) {
        if (inList) { html += '</ul>'; inList = false; }
        return;
      }
      const bolded = line.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      if (/^#{1,4}\s+/.test(line)) {
        if (inList) { html += '</ul>'; inList = false; }
        html += `<h4>${bolded.replace(/^#{1,4}\s+/, '')}</h4>`;
      } else if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
        if (!inList) { html += '<ul>'; inList = true; }
        html += `<li>${bolded.replace(/^([-*]|\d+\.)\s+/, '')}</li>`;
      } else {
        if (inList) { html += '</ul>'; inList = false; }
        html += `<p style="margin:4px 0;">${bolded}</p>`;
      }
    });
    if (inList) html += '</ul>';
    return html;
  }

  async function renderAiView() {
    const dateInput = $('#aiDateInput');
    if (dateInput && !dateInput.value) dateInput.value = aiAuditDate;
    else if (dateInput) aiAuditDate = dateInput.value;

    const deptSel = $('#aiDeptFilter');
    const allDepts = getAllDepartments();
    if (deptSel) {
      deptSel.innerHTML = `<option value="all">All Departments</option>` + allDepts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
      deptSel.value = allDepts.includes(aiDeptFilter) ? aiDeptFilter : 'all';
      aiDeptFilter = deptSel.value;
    }

    // Grab local GPS submissions (and cloud ones if available)
    aiLastGpsProofs = Array.isArray(state.checkinSubmissions) ? [...state.checkinSubmissions] : [];
    const snap = computeAiAuditSnapshot(aiAuditDate, aiDeptFilter);

    $('#aiKpiShortage').textContent = String(snap.threats.length);
    $('#aiKpiWarning').textContent = String(snap.warnings.length);
    $('#aiKpiBunk').textContent = String(snap.bunkAlerts.length);
    $('#aiKpiBunkSub').textContent = `${snap.campusPresentCount} present on campus on ${snap.date}`;
    $('#aiKpiStreaks').textContent = String(snap.streaks.length);

    $('#aiBunkBadge').textContent = `${snap.bunkAlerts.length} flagged`;
    $('#aiStreakBadge').textContent = `${snap.streaks.length} streaks`;
    $('#aiThreatBadge').textContent = `${snap.threats.length + snap.warnings.length} at risk`;

    const bunkEl = $('#aiBunkList');
    if (!snap.bunkAlerts.length) {
      bunkEl.innerHTML = `<div class="muted-meta" style="padding:8px 2px;">No on-campus bunk alerts detected for <strong>${esc(snap.date)}</strong> (${snap.sessionsToday} session${snap.sessionsToday === 1 ? '' : 's'} recorded today).</div>`;
    } else {
      bunkEl.innerHTML = snap.bunkAlerts.map((b) => `
        <div class="ai-alert-item">
          <div class="ai-alert-top">
            <strong>${esc(b.roll)} — ${esc(b.name)}</strong>
            <span class="badge ${b.gpsOnCampus || b.mainDayPresent ? 'badge-danger' : 'badge-warning'}">${b.gpsOnCampus ? 'GPS On Campus · Absent' : b.mainDayPresent ? 'Main Attendance · Absent' : 'Present Earlier · Absent'}</span>
          </div>
          <div class="ai-alert-meta"><strong>Present in:</strong> ${esc(b.presentIn.join(', '))}</div>
          <div class="ai-alert-meta" style="color:var(--absent);"><strong>Absent in:</strong> ${esc(b.absentIn.join(', '))}</div>
        </div>
      `).join('');
    }

    const streakEl = $('#aiStreakList');
    if (!snap.streaks.length) {
      streakEl.innerHTML = `<div class="muted-meta" style="padding:8px 2px;">No students currently have 2+ consecutive absences.</div>`;
    } else {
      streakEl.innerHTML = snap.streaks.slice(0, 12).map((s) => `
        <div class="ai-alert-item">
          <div class="ai-alert-top">
            <strong>${esc(s.roll)} — ${esc(s.name)}</strong>
            <span class="badge badge-danger">${s.streak} absent in a row</span>
          </div>
          <div class="ai-alert-meta">${esc(s.courseCode)} — ${esc(s.courseTitle)}${s.semester ? ' (' + esc(s.semester) + ')' : ''}</div>
        </div>
      `).join('');
    }

    const threatBody = $('#aiThreatTableBody');
    const combined = [...snap.threats, ...snap.warnings];
    if (!combined.length) {
      threatBody.innerHTML = `<tr><td colspan="7" class="muted-meta" style="text-align:center;padding:18px;">No students are below threshold or in the warning zone yet.</td></tr>`;
    } else {
      threatBody.innerHTML = combined.map((t) => {
        const badgeCls = t.severity === 'critical' ? 'badge-danger' : t.severity === 'shortage' ? 'badge-danger' : 'badge-warning';
        const badgeTxt = t.severity === 'critical' ? 'Critical' : t.severity === 'shortage' ? 'Shortage' : 'Warning';
        return `
          <tr>
            <td><strong>${esc(t.roll)}</strong></td>
            <td>${esc(t.name)}</td>
            <td>${esc(t.courseCode)} — ${esc(t.courseTitle)} <span class="muted-meta">${esc([t.department, t.semester].filter(Boolean).join(' · '))}</span></td>
            <td class="text-center">${t.present}/${t.total}</td>
            <td class="text-center"><strong>${t.rate}%</strong></td>
            <td class="text-center">${t.recoverClasses > 0 ? `+${t.recoverClasses} class${t.recoverClasses === 1 ? '' : 'es'}` : '—'}</td>
            <td><span class="badge ${badgeCls}">${badgeTxt}</span></td>
          </tr>
        `;
      }).join('');
    }
  }

  async function runGeminiOversight(question) {
    const outBox = $('#aiResponseBox');
    const btn = $('#aiAskSubmitBtn');
    const statusBadge = $('#aiGeminiStatus');
    outBox.classList.remove('hidden', 'error');

    if (!isCloud() || !auth.user) {
      outBox.classList.add('error');
      outBox.innerHTML = `<strong>Sign in required:</strong> Connect to Supabase and sign in with an Admin or approved Faculty account to ask Google AI (Gemini). The live audit panels above already work offline!`;
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Analyzing...';
    outBox.innerHTML = `<div class="ai-response-meta">Asking Google AI (Gemini)...</div><p class="muted-meta">Analyzing shortage threats, on-campus presence vs absent classes, and streaks...</p>`;

    try {
      const snap = computeAiAuditSnapshot(aiAuditDate, aiDeptFilter);
      const compactContext = {
        date: snap.date,
        department: snap.department,
        sessionsToday: snap.sessionsToday,
        campusPresentCount: snap.campusPresentCount,
        shortageCount: snap.threats.length,
        warningCount: snap.warnings.length,
        bunkAlerts: snap.bunkAlerts.slice(0, 30),
        shortageThreats: snap.threats.slice(0, 40),
        warningZone: snap.warnings.slice(0, 25),
        consecutiveAbsentStreaks: snap.streaks.slice(0, 25),
      };
      const res = await backend.askGeminiAssistant(question, compactContext);
      if (res?.configured === false) {
        if (statusBadge) { statusBadge.className = 'badge badge-warning'; statusBadge.textContent = 'API Key Not Set'; }
        outBox.innerHTML = `<div class="ai-response-meta">Google AI Setup Needed</div>
          <p>The live audit cards below are already active. To turn on Gemini chat, add your free key from <strong>Google AI Studio</strong>:</p>
          <ul>
            <li>1. Create a key at <strong>aistudio.google.com/apikey</strong></li>
            <li>2. In Supabase Dashboard → <strong>Edge Functions → Secrets</strong>, add <code>GEMINI_API_KEY</code></li>
            <li>3. Deploy the <code>gemini-assistant</code> function (included in <code>supabase/functions/gemini-assistant/index.ts</code>)</li>
          </ul>`;
        return;
      }
      if (res?.error) {
        throw new Error(res.error);
      }
      if (statusBadge) { statusBadge.className = 'badge badge-success'; statusBadge.textContent = `Gemini (${res.model || 'gemini-helium'})`; }
      outBox.innerHTML = `<div class="ai-response-meta">Google AI · ${esc(res.model || 'gemini-helium')}</div>${formatSafeAiMarkdown(res.answer || '')}`;
    } catch (err) {
      outBox.classList.add('error');
      outBox.innerHTML = `<strong>Google AI unavailable:</strong> ${esc(err.message || 'Check that the gemini-assistant Supabase Edge Function is deployed.')}`;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Ask Google AI';
    }
  }

  // ================= Register & History View =================
  function renderDailyRegister() {
    const dailyEl = $('#registerDailyContainer');
    const deptSel = $('#registerDailyDeptFilter');
    const semSel = $('#registerDailySemFilter');
    const allDepts = getAllDepartments();
    if (deptSel) {
      deptSel.innerHTML = `<option value="all">All Departments</option>` + allDepts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
      deptSel.value = allDepts.includes(registerDailyDept) ? registerDailyDept : 'all';
      registerDailyDept = deptSel.value;
    }
    if (semSel) semSel.value = registerDailySem;

    $('#registerTitle').textContent = 'Main Attendance (Day) Register';
    const entries = getDailyRecordsFiltered(registerDailyDept, registerDailySem);
    if (!entries.length) {
      dailyEl.innerHTML = `<div class="empty-state"><strong>No Day Attendance recorded yet</strong>Open <strong>Take Attendance → Main Attendance (Day)</strong> to record daily campus attendance separately from subjects.</div>`;
      return;
    }

    // Collect every student across saved entries + current pooled roster
    const stuMap = new Map();
    getDailyPoolRoster(registerDailyDept, registerDailySem).forEach((st) => {
      stuMap.set(st.id, { id: st.id, roll: st.roll, name: st.name });
    });
    entries.forEach((d) => {
      Object.entries(d.studentsMeta || {}).forEach(([k, m]) => {
        if (!stuMap.has(k)) stuMap.set(k, { id: k, roll: m.roll || k, name: m.name || k });
      });
      Object.keys(d.records || {}).forEach((k) => {
        if (!stuMap.has(k)) stuMap.set(k, { id: k, roll: k, name: k });
      });
    });
    const students = Array.from(stuMap.values()).sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));
    const th = state.settings.defaultThreshold || 75;

    const headCols = entries.map((d) => `
      <th>
        <button type="button" class="date-col-btn" data-edit-daily="${esc(d.id)}" title="${esc([d.department || 'All Dept', d.semester || 'All Sem', d.notesHeader].filter(Boolean).join(' · '))}">
          <div>${esc(formatShortDate(d.date))}</div>
          <div style="font-weight:500;opacity:0.75">${esc(d.semester || 'Day')}</div>
        </button>
      </th>
    `).join('');

    const bodyRows = students.map((st) => {
      const counts = { P: 0, A: 0, L: 0, E: 0 };
      const cells = entries.map((d) => {
        const val = d.records?.[st.id] || 'U';
        if (counts[val] !== undefined) counts[val] += 1;
        return `<td><span class="matrix-cell-btn ${val}" style="display:inline-flex;align-items:center;justify-content:center;cursor:default;">${val === 'U' ? '—' : val}</span></td>`;
      }).join('');
      const rate = computeRateFromCounts(counts);
      const badge = eligibilityBadge(rate, th);
      return `
        <tr>
          <td class="sticky-col">
            <div style="font-weight:600">${esc(st.name)}</div>
            <div style="font-size:11px;color:var(--text-muted)">${esc(st.roll)}</div>
          </td>
          ${cells}
          <td><strong>${counts.P + counts.L}</strong>/${counts.P + counts.A + counts.L}</td>
          <td><span class="badge ${badge.cls}">${rate !== null ? rate.toFixed(1) + '%' : '—'}</span></td>
        </tr>
      `;
    }).join('');

    const logCards = [...entries].reverse().map((d) => {
      const counts = { P: 0, A: 0, L: 0, E: 0 };
      Object.values(d.records || {}).forEach((v) => { if (counts[v] !== undefined) counts[v] += 1; });
      const rate = computeRateFromCounts(counts);
      const label = [d.department || 'All Departments', d.semester || 'All Semesters'].join(' · ');
      return `
        <div class="session-row-card">
          <div>
            <strong>${esc(formatLongDate(d.date))}</strong>
            <div class="muted-meta">${esc(label)}${d.notesHeader ? ' — ' + esc(d.notesHeader) : ''}</div>
          </div>
          <div class="session-row-stats">
            <span class="badge badge-success">${counts.P} P</span>
            <span class="badge badge-danger">${counts.A} A</span>
            <span class="badge badge-warning">${counts.L} L</span>
            <span class="badge badge-info">${counts.E} E</span>
            <strong class="tabular" style="min-width:52px;text-align:right">${rate !== null ? rate.toFixed(1) + '%' : '—'}</strong>
            <button type="button" class="btn btn-secondary btn-sm" data-edit-daily="${esc(d.id)}">${canEditDaily(d.department, d.semester) ? 'Edit' : 'View'}</button>
            ${isFaculty() ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--absent)" data-delete-daily="${esc(d.id)}">Delete</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    dailyEl.innerHTML = `
      <div class="matrix-wrap" style="margin-bottom:18px;">
        <table class="matrix-table">
          <thead>
            <tr>
              <th class="sticky-col">Student</th>
              ${headCols}
              <th>Days Att/Tot</th>
              <th>Day %</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
      <div class="sessions-list">${logCards}</div>
    `;
  }

  function exportDayAttendanceCsv() {
    const entries = getDailyRecordsFiltered(registerDailyDept, registerDailySem);
    if (!entries.length) { toast('No Day Attendance records to export.', 'info'); return; }
    const stuMap = new Map();
    getDailyPoolRoster(registerDailyDept, registerDailySem).forEach((st) => stuMap.set(st.id, st));
    entries.forEach((d) => {
      Object.entries(d.studentsMeta || {}).forEach(([k, m]) => { if (!stuMap.has(k)) stuMap.set(k, { id: k, roll: m.roll || k, name: m.name || k }); });
    });
    const students = Array.from(stuMap.values()).sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));
    const header = ['Roll No', 'Student Name', ...entries.map((d) => `${d.date} (${d.semester || 'Day'})`), 'Days Present', 'Days Late', 'Days Excused', 'Days Absent', 'Day Attendance %'];
    const rows = students.map((st) => {
      const counts = { P: 0, A: 0, L: 0, E: 0 };
      const marks = entries.map((d) => {
        const v = d.records?.[st.id] || '';
        if (counts[v] !== undefined) counts[v] += 1;
        return v;
      });
      const rate = computeRateFromCounts(counts);
      return [st.roll, st.name, ...marks, counts.P, counts.L, counts.E, counts.A, rate !== null ? rate.toFixed(1) : ''];
    });
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    downloadFile('main_day_attendance.csv', csv, 'text/csv;charset=utf-8;');
    toast('Exported Day Attendance CSV.', 'success');
  }

  function renderRegister() {
    const isDaily = registerSubView === 'daily';
    $('#registerCourseSelect')?.classList.toggle('hidden', isDaily);
    $('#registerDailyDeptFilter')?.classList.toggle('hidden', !isDaily);
    $('#registerDailySemFilter')?.classList.toggle('hidden', !isDaily);
    const matrixEl = $('#registerMatrixContainer');
    const logEl = $('#registerSessionsContainer');
    const dailyEl = $('#registerDailyContainer');
    matrixEl.classList.toggle('hidden', registerSubView !== 'matrix');
    logEl.classList.toggle('hidden', registerSubView !== 'sessions');
    dailyEl?.classList.toggle('hidden', !isDaily);

    if (isDaily) {
      renderDailyRegister();
      return;
    }

    const courseId = $('#registerCourseSelect').value || state.activeCourseId || state.courses[0]?.id;
    const course = getCourse(courseId);
    if (!course) {
      matrixEl.innerHTML = `<div class="empty-state"><strong>No course selected</strong>Add a course first to view its register.</div>`;
      logEl.innerHTML = '';
      return;
    }

    $('#registerTitle').textContent = `${course.code} Attendance Register`;
    const roster = getRoster(course.id);
    const sessions = getCourseSessions(course.id);
    const th = getCourseThreshold(course);

    if (!sessions.length) {
      const msg = `<div class="empty-state"><strong>No sessions recorded yet</strong>Take attendance for ${esc(course.code)} to populate this register.</div>`;
      matrixEl.innerHTML = msg;
      logEl.innerHTML = msg;
      return;
    }

    // Matrix Grid
    const headCols = sessions
      .map(
        (s) => `
        <th>
          <button type="button" class="date-col-btn" data-edit-session="${esc(s.id)}" title="${esc(s.topic || s.slot)} — click to edit">
            <div>${esc(formatShortDate(s.date))}</div>
            <div style="font-weight:500;opacity:0.75">${esc(s.slot.split(' ')[0])}</div>
          </button>
        </th>
      `
      )
      .join('');

    const canEditMatrix = canEditAttendance(course.id);
    const bodyRows = roster
      .map((st) => {
        const stats = getStudentStats(course.id, st.id, sessions);
        const badge = eligibilityBadge(stats.rate, th);
        const cells = sessions
          .map((s) => {
            const val = s.records?.[st.id] || 'U';
            return `<td><button type="button" ${canEditMatrix ? '' : 'disabled'} class="matrix-cell-btn ${val}" data-cycle-sid="${esc(st.id)}" data-cycle-ses="${esc(s.id)}" title="${canEditMatrix ? 'Click to change status' : 'Read-only (Students can only view)'}">${val === 'U' ? '—' : val}</button></td>`;
          })
          .join('');
        return `
          <tr>
            <td class="sticky-col">
              <div style="font-weight:600">${esc(st.name)}</div>
              <div style="font-size:11px;color:var(--text-muted)">${esc(st.roll)}</div>
            </td>
            ${cells}
            <td><strong>${stats.P + stats.L}</strong>/${stats.P + stats.A + stats.L}</td>
            <td><span class="badge ${badge.cls}">${stats.rate !== null ? stats.rate.toFixed(1) + '%' : '—'}</span></td>
          </tr>
        `;
      })
      .join('');

    matrixEl.innerHTML = `
      <table class="matrix-table">
        <thead>
          <tr>
            <th class="sticky-col">Student</th>
            ${headCols}
            <th>Att/Tot</th>
            <th>%</th>
          </tr>
        </thead>
        <tbody>${bodyRows}</tbody>
      </table>
    `;

    // Session Log (newest first)
    const revSessions = [...sessions].reverse();
    logEl.innerHTML = revSessions
      .map((s) => {
        const ct = getSessionCounts(s, roster);
        return `
          <div class="session-log-item">
            <div>
              <div class="session-log-title">${esc(formatLongDate(s.date))} · ${esc(s.slot)}</div>
              <div class="session-log-meta">${esc(s.topic || 'No lecture topic added')}</div>
            </div>
            <div class="session-log-stats">
              <span class="badge badge-success">${ct.P} P</span>
              <span class="badge badge-danger">${ct.A} A</span>
              <span class="badge badge-warning">${ct.L} L</span>
              <span class="badge badge-info">${ct.E} E</span>
              <strong class="tabular" style="min-width:52px;text-align:right">${ct.rate !== null ? ct.rate.toFixed(1) + '%' : '—'}</strong>
              <button class="btn btn-secondary btn-sm" data-edit-session="${esc(s.id)}">${canEditAttendance(course.id) ? 'Edit' : 'View'}</button>
              ${isFaculty() ? `<button class="btn btn-ghost btn-sm" style="color:var(--absent)" data-delete-session="${esc(s.id)}">Delete</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
  }

  function exportCourseMatrixCsv(courseId) {
    const course = getCourse(courseId);
    if (!course) return;
    const roster = getRoster(course.id);
    const sessions = getCourseSessions(course.id);

    const header = ['Roll No', 'Student Name', 'Email', ...sessions.map((s) => `${s.date} (${s.slot})`), 'Present', 'Late', 'Excused', 'Absent', 'Attendance %'];
    const rows = roster.map((st) => {
      const stats = getStudentStats(course.id, st.id, sessions);
      return [
        st.roll,
        st.name,
        st.email || '',
        ...sessions.map((s) => s.records?.[st.id] || ''),
        stats.P,
        stats.L,
        stats.E,
        stats.A,
        stats.rate !== null ? stats.rate.toFixed(1) : '',
      ];
    });

    const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    downloadFile(`${course.code}_attendance_register.csv`, csv, 'text/csv;charset=utf-8;');
    toast(`Exported ${course.code} register CSV.`, 'success');
  }

  // ================= Courses & Students View =================
  function renderCoursesView() {
    if (!manageCourseId || !getCourse(manageCourseId)) {
      manageCourseId = state.courses[0]?.id || null;
    }

    const fac = isFaculty();
    $('#addCourseBtn').classList.toggle('hidden', !fac);
    $('#addStudentBtn').classList.toggle('hidden', !fac);
    $('#bulkImportBtn').classList.toggle('hidden', !fac);
    $('#manageCrsBtn').classList.toggle('hidden', !(fac && manageCourseId));

    const listEl = $('#courseManageList');
    const visibleCourses = coursesDeptFilter === 'all'
      ? state.courses
      : state.courses.filter((c) => (c.department || '') === coursesDeptFilter);
    if (!visibleCourses.length) {
      listEl.innerHTML = `<div class="empty-state"><strong>No courses found</strong>${state.courses.length ? 'No courses in this department yet.' : (fac ? 'Click "+ Add Course" to create one.' : 'No courses available yet.')}</div>`;
    } else {
      listEl.innerHTML = visibleCourses
        .map((c) => {
          const count = getRoster(c.id).length;
          const active = c.id === manageCourseId;
          const crBadge = isCourseCr(c.id) && !fac ? `<span class="badge badge-warning">CR</span>` : '';
          const editors = getCourseEditors(c.id);
          const crSummary = editors.length
            ? `<div class="course-cr-chip" title="${esc(editors.map((e) => (e.crName || e.email) + (e.department ? ' · ' + e.department : '')).join(', '))}">CR: ${esc(editors.map((e) => e.crName || e.email.split('@')[0]).join(', '))}</div>`
            : '';
          return `
            <div class="course-item ${active ? 'active' : ''}" data-select-course="${esc(c.id)}">
              <div class="course-item-head">
                <span class="course-item-code">${esc(c.code)}${c.semester ? ' · ' + esc(c.semester) : ''} ${crBadge}</span>
                ${
                  fac
                    ? `<div class="course-item-actions">
                        <button type="button" class="mini-icon-btn" data-edit-course="${esc(c.id)}" title="Edit course">Edit</button>
                        <button type="button" class="mini-icon-btn danger" data-delete-course="${esc(c.id)}" title="Delete course">Delete</button>
                      </div>`
                    : ''
                }
              </div>
              <div class="course-item-title">${esc(c.title)}</div>
              <div class="course-faculty-line">${esc(c.facultyName || state.settings.instructor || 'Faculty unassigned')}</div>
              <div class="course-item-meta">${c.department ? esc(c.department) + ' · ' : ''}${count} students · ${esc(c.room || 'No room')}</div>
              ${crSummary}
            </div>
          `;
        })
        .join('');
    }

    const course = getCourse(manageCourseId);
    const tbody = $('#rosterTableBody');
    if (!course) {
      $('#rosterTitle').textContent = 'Student Roster';
      $('#rosterSubtitle').textContent = 'Create or select a course above';
      $('#rosterCountLabel').textContent = '0 students';
      tbody.innerHTML = '';
      return;
    }

    $('#rosterTitle').textContent = `${course.code} — Student Roster`;
    $('#rosterSubtitle').textContent = `${course.title}${course.semester ? ' · ' + course.semester : ''}${course.facultyName ? ' · ' + course.facultyName : ''}`;

    const q = ($('#rosterSearchInput').value || '').trim().toLowerCase();
    const sessions = getCourseSessions(course.id);
    const th = getCourseThreshold(course);
    const roster = getRoster(course.id)
      .filter((st) => !q || st.name.toLowerCase().includes(q) || st.roll.toLowerCase().includes(q) || (st.email || '').toLowerCase().includes(q))
      .sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));

    $('#rosterCountLabel').textContent = `${roster.length} student${roster.length === 1 ? '' : 's'}`;

    if (!roster.length) {
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state"><strong>No students found</strong>${fac ? 'Add a student manually or use Bulk Import CSV.' : 'No students enrolled yet.'}</div></td></tr>`;
      return;
    }

    const courseCrEmails = new Set(getCourseEditors(course.id).map((e) => (e.email || '').toLowerCase()));
    tbody.innerHTML = roster
      .map((st) => {
        const stats = getStudentStats(course.id, st.id, sessions);
        const badge = eligibilityBadge(stats.rate, th);
        const isCr = Boolean(st.email && courseCrEmails.has(st.email.toLowerCase()));
        const roleTag = isCr
          ? `<span class="inline-role-badge cr" title="Class CR for this course">CR</span>`
          : `<span class="inline-role-badge student">Student</span>`;
        const demoMeta = [st.gender, st.caste].filter(Boolean).join(' · ');
        const dirTag = st.fromDirectory ? ` <span class="badge badge-info" style="font-size:10px;padding:1px 6px;">Directory</span>` : '';
        const crToggleBtn = fac && st.email
          ? `<button class="btn btn-ghost btn-sm" style="color:${isCr ? 'var(--late)' : 'var(--accent-text)'}" data-toggle-cr="${esc(st.id)}">${isCr ? 'Remove CR' : 'Make CR'}</button>`
          : '';
        return `
          <tr>
            <td class="col-roll">${esc(st.roll)}</td>
            <td><strong>${esc(st.name)}</strong>${roleTag}${dirTag}${demoMeta ? `<div style="font-size:11px;color:var(--text-muted);">${esc(demoMeta)}</div>` : ''}</td>
            <td style="color:var(--text-muted)">${esc(st.email || '—')}</td>
            <td class="tabular">${stats.rate !== null ? `${stats.P + stats.L}/${stats.P + stats.A + stats.L} (${stats.rate.toFixed(0)}%)` : '—'}</td>
            <td><span class="badge ${badge.cls}">${badge.label}</span></td>
            <td class="text-right">
              ${
                fac
                  ? `<div class="roster-actions">
                       ${crToggleBtn}
                       <button class="btn btn-ghost btn-sm" data-edit-student="${esc(st.id)}">Edit</button>
                       <button class="btn btn-ghost btn-sm" style="color:var(--absent)" data-delete-student="${esc(st.id)}">Remove</button>
                     </div>`
                  : '<span class="muted-meta">—</span>'
              }
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function populateFacultySuggestions() {
    const dl = $('#facultyOptions');
    if (!dl) return;
    const names = [...new Set([
      state.settings.instructor,
      ...state.courses.map((c) => c.facultyName),
    ].filter(Boolean))].sort();
    dl.innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join('');
  }

  function renderFacultyView() {
    const fac = isFaculty();
    $('#facultyAddCourseBtn').classList.toggle('hidden', !fac);

    const filterSel = $('#facultyDeptFilter');
    const prevDept = filterSel.value || 'all';
    const depts = [...new Set(state.courses.map((c) => c.department || 'Unassigned Department'))].sort();
    filterSel.innerHTML = `<option value="all">All Departments</option>` + depts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
    filterSel.value = depts.includes(prevDept) ? prevDept : 'all';

    const activeDept = filterSel.value;
    const q = ($('#facultySearchInput').value || '').trim().toLowerCase();

    const filteredCourses = state.courses.filter((c) => {
      const dept = c.department || 'Unassigned Department';
      if (activeDept !== 'all' && dept !== activeDept) return false;
      if (q) {
        const hay = `${c.facultyName || ''} ${c.facultyEmail || ''} ${c.code} ${c.title} ${dept} ${c.semester || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const grid = $('#facultyDirectoryGrid');
    if (!filteredCourses.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><strong>No faculty or subjects found</strong>${fac ? 'Click "+ Assign Subject" to add a subject with its faculty member.' : 'Try adjusting your search or department filter.'}</div>`;
      return;
    }

    // Group subjects by faculty name
    const grouped = {};
    filteredCourses.forEach((c) => {
      const name = (c.facultyName || state.settings.instructor || 'Unassigned Faculty').trim();
      if (!grouped[name]) {
        grouped[name] = {
          name,
          email: c.facultyEmail || '',
          departments: new Set(),
          courses: [],
        };
      }
      if (!grouped[name].email && c.facultyEmail) grouped[name].email = c.facultyEmail;
      if (c.department) grouped[name].departments.add(c.department);
      grouped[name].courses.push(c);
    });

    grid.innerHTML = Object.values(grouped)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f) => {
        const subjRows = f.courses
          .map((c) => {
            const rosterCount = getRoster(c.id).length;
            const crList = getCourseEditors(c.id);
            const crText = crList.length ? ` · CR: ${crList.map((e) => e.crName || e.email.split('@')[0]).join(', ')}` : '';
            return `
              <div class="faculty-subj-row">
                <div class="faculty-subj-main">
                  <div class="faculty-subj-title">${esc(c.code)}${c.semester ? ' · ' + esc(c.semester) : ''} — ${esc(c.title)}</div>
                  <div class="faculty-subj-meta">${esc(c.department || 'No dept')} · ${rosterCount} students${esc(crText)}</div>
                </div>
                <div class="faculty-subj-actions">
                  ${fac ? `<button type="button" class="btn btn-ghost btn-sm" data-edit-course-from-fac="${esc(c.id)}">Edit</button>` : ''}
                  <button type="button" class="btn btn-secondary btn-sm" data-take-course="${esc(c.id)}">${canEditAttendance(c.id) ? 'Roll' : 'View'}</button>
                </div>
              </div>
            `;
          })
          .join('');
        return `
          <div class="faculty-card">
            <div class="faculty-card-head">
              <div class="faculty-avatar">${esc(initials(f.name))}</div>
              <div class="faculty-card-info">
                <div class="faculty-card-name">${esc(f.name)}<span class="inline-role-badge faculty">Faculty</span></div>
                <div class="faculty-card-meta">${esc(f.email || Array.from(f.departments).join(', ') || 'Faculty')}</div>
              </div>
              <span class="badge badge-info">${f.courses.length} subject${f.courses.length === 1 ? '' : 's'}</span>
            </div>
            <div class="faculty-subjects-list">${subjRows}</div>
          </div>
        `;
      })
      .join('');
  }

  // Course & Student Modals
  function openCourseModal(courseId) {
    populateFacultySuggestions();
    const form = $('#courseForm');
    form.reset();
    if (courseId) {
      const c = getCourse(courseId);
      if (!c) return;
      $('#courseModalTitle').textContent = 'Edit Course';
      $('#courseEditId').value = c.id;
      $('#courseCodeInput').value = c.code;
      $('#courseSemesterInput').value = c.semester || 'Sem 5';
      $('#courseTitleInput').value = c.title;
      $('#courseDeptInput').value = c.department || state.settings.department || '';
      $('#courseFacultyInput').value = c.facultyName || state.settings.instructor || '';
      $('#courseFacultyEmailInput').value = c.facultyEmail || '';
      $('#courseRoomInput').value = c.room || '';
      $('#courseThresholdInput').value = getCourseThreshold(c);
      $('#courseScheduleInput').value = c.schedule || '';
      $('#courseCreditsInput').value = c.credits || 4;
    } else {
      $('#courseModalTitle').textContent = 'Add New Course';
      $('#courseEditId').value = '';
      $('#courseSemesterInput').value = 'Sem 5';
      $('#courseDeptInput').value = state.settings.department || '';
      $('#courseFacultyInput').value = state.settings.instructor || '';
      $('#courseFacultyEmailInput').value = '';
      $('#courseThresholdInput').value = state.settings.defaultThreshold || 75;
    }
    $('#courseModal').classList.remove('hidden');
  }

  function openStudentModal(studentId) {
    if (!manageCourseId) {
      toast('Select or create a course first.', 'error');
      return;
    }
    $('#studentForm').reset();
    if (studentId) {
      const st = getRoster(manageCourseId).find((s) => s.id === studentId);
      if (!st) return;
      $('#studentModalTitle').textContent = 'Edit Student';
      $('#studentEditId').value = st.id;
      $('#studentRollInput').value = st.roll;
      $('#studentYearInput').value = st.year || '';
      $('#studentNameInput').value = st.name;
      $('#studentEmailInput').value = st.email || '';
    } else {
      $('#studentModalTitle').textContent = 'Add Student';
      $('#studentEditId').value = '';
    }
    $('#studentModal').classList.remove('hidden');
  }

  function parseBulkLines(text) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const parsed = [];
    const existingRolls = new Set(getRoster(manageCourseId).map((s) => s.roll.toLowerCase()));
    let skipped = 0;

    lines.forEach((line) => {
      // Skip common CSV header rows
      if (/^roll\s*(no|number)?\s*,/i.test(line)) return;
      const parts = line.split(/,|\t/).map((p) => p.trim().replace(/^"|"$/g, ''));
      if (parts.length < 2 || !parts[0] || !parts[1]) {
        skipped += 1;
        return;
      }
      if (existingRolls.has(parts[0].toLowerCase())) {
        skipped += 1;
        return;
      }
      existingRolls.add(parts[0].toLowerCase());
      parsed.push({
        id: createId('stu'),
        roll: parts[0],
        name: parts[1],
        email: parts[2] || '',
        year: parts[3] || '',
      });
    });

    return { parsed, skipped };
  }

  function updateBulkPreview() {
    const { parsed, skipped } = parseBulkLines($('#bulkCsvTextarea').value);
    const el = $('#bulkImportPreview');
    if (!parsed.length && !skipped) {
      el.textContent = 'Paste student rows above to preview import counts.';
    } else {
      el.innerHTML = `Ready to import <strong>${parsed.length}</strong> new student(s). ${skipped ? `<span style="color:var(--late)">${skipped} duplicate or invalid line(s) will be skipped.</span>` : ''}`;
    }
  }

  // ================= Reports & Print View =================
  function renderReports() {
    const courseId = $('#reportCourseSelect').value || state.activeCourseId || state.courses[0]?.id;
    const course = getCourse(courseId);
    if (!course) {
      $('#reportTableBody').innerHTML = `<tr><td colspan="9"><div class="empty-state"><strong>No course available</strong>Add a course to generate reports.</div></td></tr>`;
      return;
    }

    const fromDate = $('#reportFromDate').value || '';
    const toDate = $('#reportToDate').value || '';
    const statusFilter = $('#reportFilterStatus').value || 'all';
    const th = getCourseThreshold(course);

    const sessions = getCourseSessions(course.id, fromDate, toDate);
    const roster = getRoster(course.id).sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));

    $('#reportCollegeName').textContent = state.settings.institution || 'College Attendance Report';
    $('#reportMetaGrid').innerHTML = `
      <span><strong>Course:</strong> ${esc(course.code)} — ${esc(course.title)}${course.semester ? ' (' + esc(course.semester) + ')' : ''}</span>
      <span><strong>Faculty:</strong> ${esc(course.facultyName || state.settings.instructor || '—')}</span>
      <span><strong>Term:</strong> ${esc(state.settings.term || '—')}</span>
      <span><strong>Date Range:</strong> ${fromDate || toDate ? `${esc(fromDate || 'Start')} to ${esc(toDate || 'Today')}` : 'All recorded sessions'}</span>
      <span><strong>Minimum Required:</strong> ${th}%</span>
    `;

    const rows = roster.map((st) => {
      const stats = getStudentStats(course.id, st.id, sessions);
      const badge = eligibilityBadge(stats.rate, th);
      return { st, stats, badge };
    });

    const filteredRows = rows.filter((r) => statusFilter === 'all' || r.badge.key === statusFilter);
    const eligibleCount = rows.filter((r) => r.badge.key === 'eligible').length;
    const shortageCount = rows.filter((r) => r.badge.key === 'shortage').length;
    const avgRate = rows.filter((r) => r.stats.rate !== null);
    const classAvg = avgRate.length ? avgRate.reduce((a, b) => a + b.stats.rate, 0) / avgRate.length : null;

    $('#reportSummaryStrip').innerHTML = `
      <div class="rep-stat"><span>Sessions Held</span><strong>${sessions.length}</strong></div>
      <div class="rep-stat"><span>Class Average</span><strong>${classAvg !== null ? classAvg.toFixed(1) + '%' : '—'}</strong></div>
      <div class="rep-stat"><span>Eligible (≥ ${th + 10}%)</span><strong style="color:var(--present)">${eligibleCount}</strong></div>
      <div class="rep-stat"><span>Shortage (&lt; ${th}%)</span><strong style="color:var(--absent)">${shortageCount}</strong></div>
    `;

    if (!filteredRows.length) {
      $('#reportTableBody').innerHTML = `<tr><td colspan="9"><div class="empty-state"><strong>No matching records</strong>Try adjusting your date range or eligibility filter.</div></td></tr>`;
      return;
    }

    $('#reportTableBody').innerHTML = filteredRows
      .map(
        ({ st, stats, badge }) => `
        <tr>
          <td class="col-roll">${esc(st.roll)}</td>
          <td><strong>${esc(st.name)}</strong></td>
          <td class="text-center tabular">${stats.P}</td>
          <td class="text-center tabular">${stats.L}</td>
          <td class="text-center tabular">${stats.E}</td>
          <td class="text-center tabular">${stats.A}</td>
          <td class="text-center tabular">${stats.P + stats.A + stats.L}</td>
          <td class="text-center tabular"><strong>${stats.rate !== null ? stats.rate.toFixed(1) + '%' : '—'}</strong></td>
          <td><span class="badge ${badge.cls}">${badge.label}</span></td>
        </tr>
      `
      )
      .join('');
  }

  function exportReportSummaryCsv() {
    const courseId = $('#reportCourseSelect').value || state.activeCourseId;
    const course = getCourse(courseId);
    if (!course) return;
    const fromDate = $('#reportFromDate').value || '';
    const toDate = $('#reportToDate').value || '';
    const th = getCourseThreshold(course);
    const sessions = getCourseSessions(course.id, fromDate, toDate);
    const roster = getRoster(course.id);

    const header = ['Roll No', 'Student Name', 'Present', 'Late', 'Excused', 'Absent', 'Total Classes', 'Attendance %', 'Eligibility'];
    const rows = roster.map((st) => {
      const stats = getStudentStats(course.id, st.id, sessions);
      const badge = eligibilityBadge(stats.rate, th);
      return [st.roll, st.name, stats.P, stats.L, stats.E, stats.A, stats.P + stats.A + stats.L, stats.rate !== null ? stats.rate.toFixed(1) : '', badge.label];
    });
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    downloadFile(`${course.code}_attendance_summary.csv`, csv, 'text/csv;charset=utf-8;');
    toast(`Downloaded ${course.code} summary CSV.`, 'success');
  }

  // ================= Settings View =================
  function renderSettingsStudents(canEditSettings, allDepts) {
    const deptSel = $('#dirDeptSelect');
    const filterDeptSel = $('#dirFilterDept');
    const filterSemSel = $('#dirFilterSem');
    const tbody = $('#settingsStudentsBody');
    const countBadge = $('#dirCountBadge');
    if (!deptSel || !tbody) return;

    const prevDept = deptSel.value;
    deptSel.innerHTML = allDepts.length
      ? allDepts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('')
      : `<option value="">Add a department above first</option>`;
    if (allDepts.includes(prevDept)) deptSel.value = prevDept;

    if (filterDeptSel) {
      filterDeptSel.innerHTML = `<option value="all">All Departments</option>` + allDepts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
      filterDeptSel.value = allDepts.includes(dirFilterDept) ? dirFilterDept : 'all';
      dirFilterDept = filterDeptSel.value;
    }
    if (filterSemSel) filterSemSel.value = dirFilterSem;

    $$('#settingsStudentForm input, #settingsStudentForm select, #settingsStudentForm button').forEach((el) => {
      el.disabled = !canEditSettings || (el.type === 'submit' && !allDepts.length);
    });

    const q = dirSearch.trim().toLowerCase();
    const filtered = (state.studentDirectory || [])
      .filter((st) => {
        if (dirFilterDept !== 'all' && (st.department || '') !== dirFilterDept) return false;
        if (dirFilterSem !== 'all' && (st.semester || '') !== dirFilterSem) return false;
        if (q && !(st.roll || '').toLowerCase().includes(q) && !(st.name || '').toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => (a.department || '').localeCompare(b.department || '') || a.roll.localeCompare(b.roll, undefined, { numeric: true }));

    if (countBadge) countBadge.textContent = `${filtered.length} student${filtered.length === 1 ? '' : 's'}`;
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="muted-meta" style="text-align:center;padding:18px;">No students added to the directory yet${dirFilterDept !== 'all' || dirFilterSem !== 'all' || q ? ' for this filter' : ''}.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((st) => `
        <tr>
          <td><strong>${esc(st.roll)}</strong></td>
          <td>${esc(st.name)}</td>
          <td>${esc(st.department || '—')}</td>
          <td>${esc(st.semester || '—')}</td>
          <td>${esc(st.gender || '—')}</td>
          <td><span class="badge badge-neutral">${esc(st.caste || '—')}</span></td>
          <td class="text-right">
            ${canEditSettings ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--absent)" data-remove-dir-student="${esc(st.id)}">Remove</button>` : '<span class="muted-meta">Read-only</span>'}
          </td>
        </tr>
      `)
      .join('');
  }

  function renderSettingsSubjects(canEditSettings, allDepts) {
    const deptSel = $('#subDeptSelect');
    const filterDeptSel = $('#subFilterDept');
    const filterSemSel = $('#subFilterSem');
    const listEl = $('#settingsSubjectsList');
    if (!deptSel || !listEl) return;

    const prevDept = deptSel.value;
    deptSel.innerHTML = allDepts.length
      ? allDepts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('')
      : `<option value="">Add a department above first</option>`;
    if (allDepts.includes(prevDept)) deptSel.value = prevDept;

    if (filterDeptSel) {
      filterDeptSel.innerHTML = `<option value="all">All Departments</option>` + allDepts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
      filterDeptSel.value = allDepts.includes(subFilterDept) ? subFilterDept : 'all';
      subFilterDept = filterDeptSel.value;
    }
    if (filterSemSel) filterSemSel.value = subFilterSem;

    $$('#settingsSubjectForm input, #settingsSubjectForm select, #settingsSubjectForm button').forEach((el) => {
      el.disabled = !canEditSettings || (el.type === 'submit' && !allDepts.length);
    });

    const filtered = state.courses.filter((c) => {
      if (subFilterDept !== 'all' && (c.department || '') !== subFilterDept) return false;
      if (subFilterSem !== 'all' && (c.semester || '') !== subFilterSem) return false;
      return true;
    });

    if (!filtered.length) {
      listEl.innerHTML = `<div class="muted-meta" style="padding:10px 2px;">No subjects added yet${subFilterDept !== 'all' || subFilterSem !== 'all' ? ' for this filter' : ''}. Add one above to see it in <strong>Take Attendance</strong>.</div>`;
      return;
    }

    const grouped = {};
    filtered.forEach((c) => {
      const dept = c.department || 'Unassigned Department';
      const sem = c.semester || 'No Semester';
      if (!grouped[dept]) grouped[dept] = {};
      if (!grouped[dept][sem]) grouped[dept][sem] = [];
      grouped[dept][sem].push(c);
    });

    listEl.innerHTML = Object.keys(grouped)
      .sort((a, b) => a.localeCompare(b))
      .map((dept) => {
        const sems = Object.keys(grouped[dept]).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        return `
          <div class="subject-dept-group">
            <div class="subject-dept-heading">${esc(dept)}</div>
            ${sems
              .map((sem) => `
                <div class="subject-sem-row">
                  <span class="subject-sem-label">${esc(sem)}</span>
                  <div class="subject-sem-chips">
                    ${grouped[dept][sem]
                      .sort((a, b) => a.title.localeCompare(b.title))
                      .map((c) => `
                        <span class="dept-chip" title="${esc(c.facultyName ? 'Faculty: ' + c.facultyName : c.code)}">
                          <span><strong>${esc(c.code)}</strong> · ${esc(c.title)}${c.facultyName ? ' <span class="muted-meta">(' + esc(c.facultyName) + ')</span>' : ''}</span>
                          ${canEditSettings ? `<button type="button" class="dept-chip-del" data-remove-setting-subject="${esc(c.id)}" title="Remove subject">&times;</button>` : ''}
                        </span>
                      `)
                      .join('')}
                  </div>
                </div>
              `)
              .join('')}
          </div>
        `;
      })
      .join('');
  }

  function renderSettings() {
    $('#settingInstitution').value = state.settings.institution || '';
    $('#settingDepartment').value = state.settings.department || '';
    $('#settingTerm').value = state.settings.term || '';
    $('#settingInstructor').value = state.settings.instructor || '';
    $('#settingThreshold').value = state.settings.defaultThreshold ?? 75;
    $('#settingLateWeight').value = String(state.settings.lateWeight ?? 1);
    $('#settingExcusedPolicy').value = state.settings.excusedPolicy || 'exclude';

    const canEditSettings = !isCloud() || isAdmin();
    const roBanner = $('#settingsReadOnlyBanner');
    if (roBanner) roBanner.classList.toggle('hidden', canEditSettings);

    $$('#settingsForm input, #settingsForm select, #settingsForm button[type="submit"]').forEach((el) => {
      el.disabled = !canEditSettings;
    });

    // Campus GPS Geofence settings
    const latEl = $('#settingCampusLat');
    if (latEl) {
      const hasGps = state.settings.campusLat !== null && state.settings.campusLat !== undefined && state.settings.campusLng !== null && state.settings.campusLng !== undefined;
      latEl.value = hasGps ? state.settings.campusLat : '';
      $('#settingCampusLng').value = hasGps ? state.settings.campusLng : '';
      $('#settingCampusRadius').value = state.settings.campusRadiusM || 200;
      const gBadge = $('#campusGpsBadge');
      gBadge.className = `badge ${hasGps ? 'badge-success' : 'badge-neutral'}`;
      gBadge.textContent = hasGps ? `Set (${state.settings.campusRadiusM || 200} m)` : 'Not Configured';
      $$('#campusGpsForm input, #campusGpsForm button').forEach((el) => { el.disabled = !canEditSettings; });
    }

    // Departments manager chips
    $$('#addDeptForm input, #addDeptForm button').forEach((el) => { el.disabled = !canEditSettings; });
    const deptWrap = $('#deptChipsContainer');
    const allDeptsForSettings = getAllDepartments();
    if (deptWrap) {
      const customSet = new Set(state.departments || []);
      deptWrap.innerHTML = allDeptsForSettings.length
        ? allDeptsForSettings
            .map(
              (d) => `
              <span class="dept-chip">
                <span>${esc(d)}</span>
                ${canEditSettings && customSet.has(d) ? `<button type="button" class="dept-chip-del" data-remove-dept="${esc(d)}" title="Remove department">&times;</button>` : ''}
              </span>
            `
            )
            .join('')
        : `<span class="muted-meta">No departments added yet.</span>`;
    }

    // Department & Semester wise Subjects manager
    renderSettingsSubjects(canEditSettings, allDeptsForSettings);

    // Master Department-wise Student Directory (Admin-managed)
    renderSettingsStudents(canEditSettings, allDeptsForSettings);

    // Data Backup & Management controls (read-only for non-admin in Cloud Mode)
    ['#importJsonInput', '#resetDemoBtn', '#clearAllDataBtn'].forEach((sel) => {
      const el = $(sel);
      if (el) el.disabled = !canEditSettings;
    });
    const importLabel = $('#importJsonInput')?.closest('.file-btn');
    if (importLabel) {
      importLabel.style.opacity = canEditSettings ? '' : '0.45';
      importLabel.style.pointerEvents = canEditSettings ? '' : 'none';
    }

    // Cloud DB connection card (visible only to Admin when cloud is connected, or in unconfigured Local Mode)
    const cloudDbCard = $('#cloudDbCard');
    const canManageCloud = !isCloud() || isAdmin();
    if (cloudDbCard) cloudDbCard.classList.toggle('hidden', !canManageCloud);
    if (backend && canManageCloud) {
      const cfg = backend.getConfig();
      $('#cfgSupabaseUrl').value = cfg.url || '';
      $('#cfgSupabaseKey').value = cfg.anonKey || '';
      const badge = $('#cloudConnBadge');
      if (isCloud()) {
        badge.className = 'badge badge-success';
        badge.textContent = cfg.source === 'config.js' ? 'Connected (config.js)' : 'Connected';
        $('#cloudCardSubtitle').textContent = `Connected to ${cfg.url}`;
      } else {
        badge.className = 'badge badge-neutral';
        badge.textContent = 'Local Mode';
        $('#cloudCardSubtitle').textContent = 'Connect Postgres + Auth so Faculty & Class CRs sync across devices';
      }
      $('#pushLocalToCloudBtn').classList.toggle('hidden', !(isCloud() && isAdmin()));
    }

    // Admin Role Management & Portal Common Passwords
    const adminCard = $('#adminRolesCard');
    const pcCard = $('#portalPasscodesCard');
    if (isCloud() && isAdmin()) {
      adminCard.classList.remove('hidden');
      pcCard?.classList.remove('hidden');
      loadAdminProfiles();
      loadPortalPasscodeStatus();
    } else {
      adminCard.classList.add('hidden');
      pcCard?.classList.add('hidden');
    }
  }

  // ================= Cloud Auth, CR Management & Sync Helpers =================
  function setAuthPortal(portal) {
    const p = PORTAL_META[portal] ? portal : 'student';
    auth.portal = p;
    const meta = PORTAL_META[p];

    $$('#authPortalPicker .portal-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.portal === p);
    });
    $('#authModalTitle').textContent = meta.title;
    $('#authPortalSubtitle').textContent = meta.subtitle;
    $('#authEmailInput').placeholder = meta.emailPlaceholder;
    $('#authPortalFootnote').textContent = meta.footnote;
    $('#authAdminOnlyNote')?.classList.toggle('hidden', p !== 'admin');
    $('#authSignupTabBtn')?.classList.toggle('hidden', !meta.allowSignup);
    const pcField = $('#authPortalPasscodeField');
    const pcInput = $('#authPortalPasscodeInput');
    if (pcField && pcInput) {
      pcField.classList.toggle('hidden', !meta.needsPasscode);
      pcInput.required = Boolean(meta.needsPasscode);
      pcInput.value = '';
      if (meta.needsPasscode) {
        $('#authPortalPasscodeLabel').textContent = meta.passcodeLabel;
        pcInput.placeholder = meta.passcodePlaceholder;
      }
    }
    $('#authErrorBox').classList.add('hidden');
    $('#authSuccessBox').classList.add('hidden');

    if (!meta.allowSignup && auth.mode === 'signup') {
      setAuthMode('signin');
    } else {
      setAuthMode(auth.mode);
    }
  }

  function openAuthModal(portal = 'student', mode = 'signin') {
    $('#authErrorBox').classList.add('hidden');
    $('#authSuccessBox').classList.add('hidden');
    $('#authUnconfiguredNotice').classList.toggle('hidden', isCloud());
    auth.mode = mode === 'signup' ? 'signup' : 'signin';
    setAuthPortal(typeof portal === 'string' ? portal : 'student');
    $('#authModal').classList.remove('hidden');
  }

  function setAuthMode(mode) {
    const meta = PORTAL_META[auth.portal] || PORTAL_META.student;
    const safeMode = mode === 'signup' && meta.allowSignup ? 'signup' : 'signin';
    auth.mode = safeMode;
    const isSignup = safeMode === 'signup';
    $$('#authModeToggle .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.authMode === safeMode));
    $('#authNameField').classList.toggle('hidden', !isSignup);
    $('#authNameInput').required = isSignup;

    // Show role-specific profile collection fields during signup
    const detailsWrap = $('#authSignupDetailsWrap');
    const facFields = $('#authFacultyFields');
    const stuFields = $('#authStudentFields');
    if (detailsWrap) detailsWrap.classList.toggle('hidden', !isSignup);
    if (facFields) facFields.classList.toggle('hidden', !(isSignup && auth.portal === 'faculty'));
    if (stuFields) stuFields.classList.toggle('hidden', !(isSignup && auth.portal === 'student'));
    $('#authDeptInput').required = isSignup;
    $('#authSubjectInput').required = isSignup && auth.portal === 'faculty';

    $('#forgotPwdRow')?.classList.toggle('hidden', isSignup);
    $('#authSubmitBtn').textContent = isSignup ? meta.submitSignup : meta.submitSignin;
    $('#authModalTitle').textContent = isSignup ? `Create ${auth.portal === 'faculty' ? 'Faculty' : 'Student / CR'} Account` : meta.title;
    const pwdLabel = $('#authPasswordLabel');
    const pwdHint = $('#authPasswordHint');
    if (pwdLabel) {
      pwdLabel.textContent = isSignup ? 'Create Your Own Secret Password *' : 'Your Personal Secret Password';
    }
    if (pwdHint) {
      pwdHint.textContent = isSignup
        ? 'Choose a private password only you know (6+ characters) — separate from the shared portal password.'
        : 'Enter the personal secret password you created for your Gmail account.';
    }
  }

  function isEmailAssignedAsAnyCr(email) {
    if (!email) return false;
    const target = String(email).toLowerCase();
    return Object.values(state.courseEditorsByCourse || {}).some((list) =>
      (list || []).some((ed) => (ed.email || '').toLowerCase() === target)
    );
  }

  function openCrModal() {
    const course = getCourse(manageCourseId);
    if (!course) return;
    $('#crModalSubtitle').textContent = `${course.code} — ${course.title}: pick an enrolled student or manually enter any Class CR's department, semester, name, and email.`;
    $('#crDeptInput').value = course.department || state.settings.department || '';
    $('#crSemesterInput').value = course.semester || 'Sem 5';
    $('#crNameInput').value = '';
    $('#crEmailInput').value = '';
    $('#crDeptFilter').value = 'all';

    // Populate quick-pick dropdown from enrolled roster
    const qp = $('#crQuickPickSelect');
    if (qp) {
      const roster = getRoster(manageCourseId).sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));
      qp.innerHTML = `<option value="">— Pick a student to auto-fill, or type manually below —</option>` +
        roster.map((st) => `<option value="${esc(st.id)}">${esc(st.roll)} — ${esc(st.name)}${st.email ? ' (' + esc(st.email) + ')' : ' (no email)'}</option>`).join('');
    }

    renderCrList();
    $('#crModal').classList.remove('hidden');
  }

  function renderCrList() {
    const list = getCourseEditors(manageCourseId);
    const filterSel = $('#crDeptFilter');
    const prevFilter = filterSel.value || 'all';

    // Collect distinct departments across this course's CRs
    const depts = [...new Set(list.map((e) => e.department || 'Unassigned Department'))].sort();
    filterSel.innerHTML = `<option value="all">All Departments</option>` + depts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
    if (depts.includes(prevFilter)) filterSel.value = prevFilter;
    else filterSel.value = 'all';

    const activeFilter = filterSel.value;
    const filtered = activeFilter === 'all' ? list : list.filter((e) => (e.department || 'Unassigned Department') === activeFilter);
    $('#crCountLabel').textContent = `${filtered.length} CR${filtered.length === 1 ? '' : 's'} assigned${activeFilter !== 'all' ? ' in ' + activeFilter : ''}`;

    const el = $('#crListContainer');
    if (!filtered.length) {
      el.innerHTML = `<div class="empty-state" style="padding:20px;"><strong>No Class CRs assigned yet</strong>Add a department, CR name, and college email above.</div>`;
      return;
    }

    // Group CRs by department
    const grouped = {};
    filtered.forEach((ed) => {
      const dept = ed.department || 'Unassigned Department';
      if (!grouped[dept]) grouped[dept] = [];
      grouped[dept].push(ed);
    });

    el.innerHTML = Object.keys(grouped)
      .sort()
      .map(
        (dept) => `
        <div class="cr-dept-group">
          <div class="cr-dept-heading">${esc(dept)}</div>
          ${grouped[dept]
            .map(
              (ed) => `
              <div class="cr-item">
                <div class="cr-item-main">
                  <strong>${esc(ed.crName || ed.email.split('@')[0])}<span class="inline-role-badge cr">CR</span></strong>
                  <span>${esc(ed.email)}${ed.semester ? ' · ' + esc(ed.semester) : ''}</span>
                </div>
                <button type="button" class="btn btn-ghost btn-sm" style="color:var(--absent)" data-revoke-cr="${esc(ed.id)}">Remove</button>
              </div>
            `
            )
            .join('')}
        </div>
      `
      )
      .join('');
  }

  function renderAdminProfilesTable() {
    const tbody = $('#adminProfilesBody');
    const badge = $('#pendingApprovalsBadge');
    const pendingCount = adminProfilesCache.filter((p) => (p.status || 'pending') === 'pending' && p.role !== 'admin').length;
    if (badge) {
      badge.textContent = `${pendingCount} pending`;
      badge.classList.toggle('hidden', pendingCount === 0);
    }

    const filtered = adminProfilesCache.filter((p) => {
      const st = p.role === 'admin' ? 'approved' : (p.status || 'pending');
      return adminStatusFilter === 'all' || st === adminStatusFilter;
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted-meta" style="text-align:center;padding:18px;">No users match this filter.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((p) => {
        const isSelf = p.id === auth.user?.id;
        const st = p.role === 'admin' ? 'approved' : (p.status || 'pending');
        const stBadge =
          st === 'approved'
            ? `<span class="badge badge-success">Approved</span>`
            : st === 'rejected'
              ? `<span class="badge badge-danger">Rejected</span>`
              : `<span class="badge badge-warning">Pending</span>`;
        const approveBtn = !isSelf && st !== 'approved'
          ? `<button type="button" class="btn btn-primary btn-sm" data-set-user-status="${esc(p.id)}" data-status="approved">Approve</button>`
          : '';
        const rejectBtn = !isSelf && st === 'pending'
          ? `<button type="button" class="btn btn-danger btn-sm" data-set-user-status="${esc(p.id)}" data-status="rejected">Reject</button>`
          : '';
        const revokeBtn = !isSelf && st === 'approved'
          ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--absent)" data-set-user-status="${esc(p.id)}" data-status="rejected">Revoke</button>`
          : '';
        const isCrAny = p.role === 'student' && isEmailAssignedAsAnyCr(p.email);
        const userBadge = p.role === 'admin'
          ? `<span class="inline-role-badge admin">Admin</span>`
          : p.role === 'faculty'
            ? `<span class="inline-role-badge faculty">Faculty</span>`
            : isCrAny
              ? `<span class="inline-role-badge cr">CR</span>`
              : `<span class="inline-role-badge student">Student</span>`;
        const reqHint = p.role === 'student' && p.requested_role === 'faculty'
          ? `<span class="req-role-hint">Requested: Faculty</span>`
          : '';
        const detailParts = [];
        if (p.department) detailParts.push(`<strong>${esc(p.department)}</strong>`);
        if (p.semester) detailParts.push(esc(p.semester));
        if (p.subject) detailParts.push(`Subj: ${esc(p.subject)}`);
        if (p.roll_no) detailParts.push(`Roll: ${esc(p.roll_no)}`);
        const detailHtml = detailParts.length ? detailParts.join(' · ') : '<span class="muted-meta">—</span>';
        return `
          <tr>
            <td><strong>${esc(p.full_name || '—')}</strong>${userBadge}${reqHint}</td>
            <td>${esc(p.email)}</td>
            <td style="font-size:12px;">${detailHtml}</td>
            <td>${stBadge}</td>
            <td>
              <select class="select-control compact" data-set-user-role="${esc(p.id)}" ${isSelf ? 'disabled title="You cannot demote yourself"' : ''}>
                <option value="student" ${p.role === 'student' ? 'selected' : ''}>Student</option>
                <option value="faculty" ${p.role === 'faculty' ? 'selected' : ''}>Faculty</option>
                <option value="admin" ${p.role === 'admin' ? 'selected' : ''}>Admin</option>
              </select>
            </td>
            <td class="text-right">
              <div class="admin-action-cell">
                ${approveBtn}${rejectBtn}${revokeBtn}
                ${isSelf ? '<span class="muted-meta">Owner</span>' : ''}
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  async function loadPortalPasscodeStatus() {
    if (!isCloud() || !isAdmin() || !backend?.getPortalPasscodeStatus) return;
    try {
      const rows = await backend.getPortalPasscodeStatus();
      const map = {};
      rows.forEach((r) => { map[r.portal] = r; });
      const fEl = $('#facultyPasscodeStatus');
      const sEl = $('#studentPasscodeStatus');
      if (fEl) {
        fEl.className = `badge ${map.faculty ? 'badge-success' : 'badge-warning'}`;
        fEl.textContent = map.faculty ? 'Configured' : 'Not set';
      }
      if (sEl) {
        sEl.className = `badge ${map.student ? 'badge-success' : 'badge-warning'}`;
        sEl.textContent = map.student ? 'Configured' : 'Not set';
      }
    } catch {
      // ignore if migration not yet applied
    }
  }

  async function loadAdminProfiles() {
    const tbody = $('#adminProfilesBody');
    if (!isCloud() || !isAdmin()) return;
    tbody.innerHTML = `<tr><td colspan="6" class="muted-meta">Loading users...</td></tr>`;
    try {
      adminProfilesCache = await backend.listProfiles();
      renderAdminProfilesTable();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6" style="color:var(--absent)">Failed to load users: ${esc(err.message)}</td></tr>`;
    }
  }

  async function syncFromCloud(showToast = false) {
    if (!isCloud() || !auth.user) return;
    auth.syncing = true;
    syncShellLabels();
    try {
      const access = await backend.loadUserAccess(auth.user);
      auth.profile = access.profile;
      auth.role = access.role;
      auth.status = access.status || (access.role === 'admin' ? 'approved' : 'pending');
      auth.crCourseIds = access.crCourseIds;

      // Do not query protected tables if user is pending/rejected
      if (!isApproved()) {
        auth.syncing = false;
        syncShellLabels();
        renderCurrentView();
        if (showToast) toast('Still waiting for Admin approval.', 'info');
        return;
      }

      const remote = await backend.fetchAllData();
      state.isDemo = false;
      if (remote.settings) {
        state.settings = { ...state.settings, ...remote.settings, theme: state.settings.theme };
      }
      if (Array.isArray(remote.departments) && remote.departments.length) {
        state.departments = remote.departments;
      }
      state.courses = remote.courses;
      state.studentsByCourse = remote.studentsByCourse;
      state.courseEditorsByCourse = remote.courseEditorsByCourse;
      state.sessions = remote.sessions;
      state.dailyAttendance = Array.isArray(remote.dailyAttendance) ? remote.dailyAttendance : [];
      state.studentDirectory = Array.isArray(remote.studentDirectory) ? remote.studentDirectory : [];
      if (!state.activeCourseId || !getCourse(state.activeCourseId)) {
        state.activeCourseId = state.courses[0]?.id || null;
      }
      manageCourseId = state.activeCourseId;
      if (draft.courseId && !getCourse(draft.courseId)) draft.courseId = state.activeCourseId;
      if (draft.courseId) loadSessionIntoDraft(draft.courseId, draft.date, getCourse(draft.courseId)?.defaultSlot);

      auth.syncing = false;
      syncShellLabels();
      renderCurrentView();
      if (showToast) toast('Synced latest attendance records from Supabase.', 'success');
    } catch (err) {
      auth.syncing = false;
      syncShellLabels();
      toast(`Cloud sync error: ${err.message || err}`, 'error');
    }
  }

  // ================= Event Listeners =================
  function bindEvents() {
    // Navigation
    $$('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => navigateTo(btn.dataset.view));
    });
    document.addEventListener('click', (e) => {
      const gotoBtn = e.target.closest('[data-goto]');
      if (gotoBtn) navigateTo(gotoBtn.dataset.goto);

      const takeBtn = e.target.closest('[data-take-course]');
      if (takeBtn) {
        const cid = takeBtn.dataset.takeCourse;
        const course = getCourse(cid);
        state.activeCourseId = cid;
        saveState(state);
        loadSessionIntoDraft(cid, getTodayISO(), course?.defaultSlot);
        syncShellLabels();
        navigateTo('take');
      }

      const closeBtn = e.target.closest('[data-close]');
      if (closeBtn) {
        $(`#${closeBtn.dataset.close}`).classList.add('hidden');
      }
    });

    // Close modal when clicking backdrop
    $$('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.classList.add('hidden');
      });
    });

    // Mobile sidebar drawer
    $('#menuToggleBtn').addEventListener('click', () => $('#appShell').classList.add('sidebar-open'));
    $('#sidebarCloseBtn').addEventListener('click', () => $('#appShell').classList.remove('sidebar-open'));
    $('#sidebarBackdrop').addEventListener('click', () => $('#appShell').classList.remove('sidebar-open'));

    // Topbar controls
    $('#globalCourseSelect').addEventListener('change', (e) => {
      setActiveCourse(e.target.value);
      loadSessionIntoDraft(e.target.value, draft.date, getCourse(e.target.value)?.defaultSlot);
      if (currentView === 'take') renderTakeAttendance();
    });

    $('#themeToggleBtn').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    });

    $('#quickTakeBtn').addEventListener('click', () => {
      const cid = state.activeCourseId || state.courses[0]?.id;
      if (cid) loadSessionIntoDraft(cid, getTodayISO(), getCourse(cid)?.defaultSlot);
      navigateTo('take');
    });

    // Dashboard trend toggle
    $$('#trendScopeToggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#trendScopeToggle .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        trendScope = btn.dataset.scope;
        renderTrendChart();
      });
    });

    // Department filters across views
    $('#dashDeptFilter').addEventListener('change', (e) => {
      dashDeptFilter = e.target.value;
      renderDashboard();
    });
    const applyTakeFilterSelection = () => {
      syncShellLabels();
      if (takeMode === 'main') {
        loadDailyIntoDraft($('#takeDateInput').value || draft.date || getTodayISO(), takeDeptFilter, takeSemesterFilter);
        renderTakeAttendance();
        return;
      }
      const filtered = state.courses.filter((c) => {
        if (takeDeptFilter !== 'all' && (c.department || '') !== takeDeptFilter) return false;
        if (takeSemesterFilter !== 'all' && (c.semester || '') !== takeSemesterFilter) return false;
        return true;
      });
      if (filtered.length) {
        if (!filtered.some((c) => c.id === draft.courseId)) {
          loadSessionIntoDraft(filtered[0].id, $('#takeDateInput').value, filtered[0].defaultSlot);
        }
        renderTakeAttendance();
      } else {
        draft.courseId = null;
        renderTakeAttendance();
      }
    };
    $('#takeDeptSelect').addEventListener('change', (e) => {
      takeDeptFilter = e.target.value;
      applyTakeFilterSelection();
    });
    $('#takeSemesterSelect').addEventListener('change', (e) => {
      takeSemesterFilter = e.target.value;
      applyTakeFilterSelection();
    });
    $('#coursesDeptFilter').addEventListener('change', (e) => {
      coursesDeptFilter = e.target.value;
      const filtered = coursesDeptFilter === 'all'
        ? state.courses
        : state.courses.filter((c) => (c.department || '') === coursesDeptFilter);
      if (filtered.length && !filtered.some((c) => c.id === manageCourseId)) {
        manageCourseId = filtered[0].id;
      }
      renderCoursesView();
    });
    $('#addDeptForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      const name = $('#newDeptInput').value.trim();
      if (!name) return;
      if (!Array.isArray(state.departments)) state.departments = [...DEFAULT_DEPARTMENTS];
      if (state.departments.some((d) => d.toLowerCase() === name.toLowerCase())) {
        toast('This department already exists.', 'error');
        return;
      }
      if (isCloud()) {
        try {
          await backend.addDepartment(name, auth.user?.id);
        } catch (err) {
          toast(`Failed to add department: ${err.message || err}`, 'error');
          return;
        }
      }
      state.departments.push(name);
      saveState(state);
      $('#newDeptInput').value = '';
      syncDepartmentControls();
      renderSettings();
      toast(`Added department "${name}".`, 'success');
    });
    $('#deptChipsContainer').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-remove-dept]');
      if (!btn || (isCloud() && !isAdmin())) return;
      const target = btn.dataset.removeDept;
      if (isCloud()) {
        try {
          await backend.removeDepartment(target);
        } catch (err) {
          toast(`Failed to remove department: ${err.message || err}`, 'error');
          return;
        }
      }
      state.departments = (state.departments || []).filter((d) => d !== target);
      saveState(state);
      syncDepartmentControls();
      renderSettings();
      toast(`Removed "${target}" from department list.`, 'info');
    });

    // Settings: Department & Semester wise Subjects
    $('#subFilterDept')?.addEventListener('change', (e) => {
      subFilterDept = e.target.value;
      renderSettings();
    });
    $('#subFilterSem')?.addEventListener('change', (e) => {
      subFilterSem = e.target.value;
      renderSettings();
    });
    $('#settingsSubjectForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      const department = $('#subDeptSelect').value.trim();
      const semester = $('#subSemesterSelect').value.trim();
      const title = $('#subTitleInput').value.trim();
      const facultyName = $('#subFacultyInput').value.trim();
      let code = $('#subCodeInput').value.trim().toUpperCase();
      if (!department) { toast('Add a department first.', 'error'); return; }
      if (!title) { toast('Enter a subject name.', 'error'); return; }
      if (!code) {
        const semNum = (semester.match(/\d+/) || [''])[0];
        const prefix = title.replace(/[^A-Za-z0-9]+/g, '').slice(0, 4).toUpperCase() || 'SUB';
        code = `${prefix}-${semNum ? semNum + '0' : ''}${state.courses.length + 1}`;
      }
      const dup = state.courses.some(
        (c) => (c.department || '').toLowerCase() === department.toLowerCase() &&
               (c.semester || '') === semester &&
               c.title.toLowerCase() === title.toLowerCase()
      );
      if (dup) { toast('This subject already exists for that department and semester.', 'error'); return; }

      const newCourse = {
        id: 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        code,
        semester,
        department,
        facultyName,
        facultyEmail: '',
        title,
        room: '',
        schedule: '',
        credits: 4,
        threshold: state.settings.defaultThreshold || 75,
        defaultSlot: 'Lecture 1 (09:00)',
      };
      if (isCloud()) {
        try {
          await backend.upsertCourse(newCourse, auth.user?.id);
        } catch (err) {
          toast(`Failed to add subject: ${err.message || err}`, 'error');
          return;
        }
      }
      state.courses.push(newCourse);
      if (!state.studentsByCourse[newCourse.id]) state.studentsByCourse[newCourse.id] = [];
      if (!state.courseEditorsByCourse[newCourse.id]) state.courseEditorsByCourse[newCourse.id] = [];
      if (!state.activeCourseId) state.activeCourseId = newCourse.id;
      let autoEnrolled = 0;
      try { autoEnrolled = await syncDirectoryToCourse(newCourse); } catch { /* non-blocking */ }
      saveState(state);
      $('#subCodeInput').value = '';
      $('#subTitleInput').value = '';
      $('#subFacultyInput').value = '';
      syncShellLabels();
      renderSettings();
      toast(`Added "${title}" (${semester}) under ${department}${autoEnrolled ? ` and linked ${autoEnrolled} student(s)` : ''}.`, 'success');
    });
    $('#settingsSubjectsList')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-remove-setting-subject]');
      if (!btn || (isCloud() && !isAdmin())) return;
      const cid = btn.dataset.removeSettingSubject;
      const target = getCourse(cid);
      if (!target) return;
      if (!confirm(`Remove subject "${target.code} — ${target.title}" (${target.semester || 'No Sem'}) and its attendance records?`)) return;
      if (isCloud()) {
        try {
          await backend.deleteCourse(cid);
        } catch (err) {
          toast(`Failed to remove subject: ${err.message || err}`, 'error');
          return;
        }
      }
      state.courses = state.courses.filter((c) => c.id !== cid);
      delete state.studentsByCourse[cid];
      delete state.courseEditorsByCourse[cid];
      state.sessions = state.sessions.filter((s) => s.courseId !== cid);
      if (state.activeCourseId === cid) state.activeCourseId = state.courses[0]?.id || null;
      if (manageCourseId === cid) manageCourseId = state.activeCourseId;
      if (draft.courseId === cid) draft.courseId = state.activeCourseId;
      saveState(state);
      syncShellLabels();
      renderSettings();
      toast(`Removed subject "${target.title}".`, 'info');
    });

    // Settings: Master Department-wise Student Directory (Admin-only)
    $('#dirFilterDept')?.addEventListener('change', (e) => {
      dirFilterDept = e.target.value;
      renderSettings();
    });
    $('#dirFilterSem')?.addEventListener('change', (e) => {
      dirFilterSem = e.target.value;
      renderSettings();
    });
    $('#dirSearchInput')?.addEventListener('input', (e) => {
      dirSearch = e.target.value;
      renderSettings();
    });
    $('#settingsStudentForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isCloud() && !isAdmin()) { toast('Only Admin can add students in Settings.', 'error'); return; }
      const department = $('#dirDeptSelect').value.trim();
      const semester = $('#dirSemSelect').value.trim();
      const roll = $('#dirRollInput').value.trim().toUpperCase();
      const name = $('#dirNameInput').value.trim();
      const gender = $('#dirGenderSelect').value.trim();
      const caste = $('#dirCasteSelect').value.trim();
      if (!department) { toast('Add a department first.', 'error'); return; }
      if (!roll || !name || !gender || !caste) { toast('Fill in Roll No., Name, Gender, and Caste.', 'error'); return; }

      if (!Array.isArray(state.studentDirectory)) state.studentDirectory = [];
      const dup = state.studentDirectory.some(
        (s) => (s.department || '').toLowerCase() === department.toLowerCase() &&
               (s.roll || '').toLowerCase() === roll.toLowerCase()
      );
      if (dup) { toast(`Roll No. ${roll} already exists in ${department}.`, 'error'); return; }

      const newStudent = {
        id: 'dir_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        department,
        semester,
        roll,
        name,
        gender,
        caste,
        email: '',
      };
      if (isCloud()) {
        try {
          await backend.upsertDirectoryStudent(newStudent, auth.user?.id);
        } catch (err) {
          toast(`Failed to add student: ${err.message || err}`, 'error');
          return;
        }
      }
      state.studentDirectory.push(newStudent);
      // Auto-sync into every existing course matching this Department & Semester
      let syncedCourses = 0;
      for (const c of state.courses) {
        if (c.department && c.department.toLowerCase() !== department.toLowerCase()) continue;
        if (c.semester && c.semester !== semester) continue;
        try {
          const added = await syncDirectoryToCourse(c);
          if (added > 0) syncedCourses += 1;
        } catch { /* non-blocking; shown via merged getRoster */ }
      }
      saveState(state);
      $('#dirRollInput').value = '';
      $('#dirNameInput').value = '';
      $('#dirGenderSelect').value = '';
      $('#dirCasteSelect').value = '';
      syncShellLabels();
      renderSettings();
      if (takeMode === 'main') renderTakeAttendance();
      toast(`Added ${roll} — ${name} to ${department}${syncedCourses ? ` & synced to ${syncedCourses} subject(s)` : ''}.`, 'success');
    });
    $('#syncDirToCoursesBtn')?.addEventListener('click', async () => {
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      try {
        const added = await syncDirectoryToAllCourses();
        syncShellLabels();
        renderSettings();
        toast(added ? `Synced ${added} student enrollment(s) across matching courses!` : 'All directory students are already linked to matching courses.', 'success');
      } catch (err) {
        toast(`Sync failed: ${err.message || err}`, 'error');
      }
    });
    $('#settingsStudentsBody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-remove-dir-student]');
      if (!btn || (isCloud() && !isAdmin())) return;
      const id = btn.dataset.removeDirStudent;
      const target = (state.studentDirectory || []).find((s) => s.id === id);
      if (!target || !confirm(`Remove student "${target.roll} — ${target.name}" from ${target.department}?`)) return;
      if (isCloud()) {
        try {
          await backend.deleteDirectoryStudent(id);
        } catch (err) {
          toast(`Failed to remove student: ${err.message || err}`, 'error');
          return;
        }
      }
      state.studentDirectory = state.studentDirectory.filter((s) => s.id !== id);
      saveState(state);
      renderSettings();
      if (takeMode === 'main') renderTakeAttendance();
      toast(`Removed ${target.roll} from Student Directory.`, 'info');
    });

    // Google AI Oversight controls
    $('#aiDateInput')?.addEventListener('change', (e) => {
      aiAuditDate = e.target.value || getTodayISO();
      renderAiView();
    });
    $('#aiDeptFilter')?.addEventListener('change', (e) => {
      aiDeptFilter = e.target.value;
      renderAiView();
    });
    $('#aiRefreshBtn')?.addEventListener('click', () => {
      renderAiView();
      toast('AI audit refreshed.', 'info');
    });
    $$('[data-ai-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.aiPrompt;
        const inp = $('#aiQuestionInput');
        if (inp) inp.value = q;
        runGeminiOversight(q);
      });
    });
    $('#aiAskForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = ($('#aiQuestionInput')?.value || '').trim();
      if (!q) return;
      runGeminiOversight(q);
    });

    // Take Attendance controls
    $('#takeCourseSelect').addEventListener('change', (e) => {
      const cid = e.target.value;
      state.activeCourseId = cid;
      saveState(state);
      loadSessionIntoDraft(cid, $('#takeDateInput').value, getCourse(cid)?.defaultSlot);
      syncShellLabels();
      renderTakeAttendance();
    });
    $('#takeDateInput').addEventListener('change', (e) => {
      if (takeMode === 'main') {
        loadDailyIntoDraft(e.target.value, takeDeptFilter, takeSemesterFilter);
      } else {
        loadSessionIntoDraft(draft.courseId, e.target.value, draft.slot);
      }
      renderTakeAttendance();
    });
    $('#takeSlotSelect').addEventListener('change', (e) => {
      loadSessionIntoDraft(draft.courseId, draft.date, e.target.value);
      renderTakeAttendance();
    });
    $('#takeTopicInput').addEventListener('input', (e) => {
      draft.topic = e.target.value;
      draft.dirty = true;
      updateTallyBar();
    });
    $('#takeSearchInput').addEventListener('input', (e) => {
      draft.search = e.target.value;
      draft.activeRowIdx = 0;
      renderTakeRows();
    });
    $('#takeSortSelect').addEventListener('change', (e) => {
      draft.sort = e.target.value;
      renderTakeRows();
    });
    $$('#takeStatusFilters .pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $$('#takeStatusFilters .pill').forEach((p) => p.classList.toggle('active', p === pill));
        draft.filter = pill.dataset.filter;
        draft.activeRowIdx = 0;
        renderTakeRows();
      });
    });

    $('#markAllPresentBtn').addEventListener('click', () => {
      const allowed = takeMode === 'main' ? canEditDaily(takeDeptFilter, takeSemesterFilter) : canEditAttendance(draft.courseId);
      if (!allowed) { toast('Only CRs, Faculty, or Admin can mark attendance.', 'error'); return; }
      getFilteredDraftStudents().forEach((item) => {
        draft.records[item.student.id] = 'P';
      });
      draft.dirty = true;
      renderTakeRows();
      updateTallyBar();
      toast('Marked all visible students Present.', 'info');
    });
    $('#markAllAbsentBtn').addEventListener('click', () => {
      const allowed = takeMode === 'main' ? canEditDaily(takeDeptFilter, takeSemesterFilter) : canEditAttendance(draft.courseId);
      if (!allowed) { toast('Only CRs, Faculty, or Admin can mark attendance.', 'error'); return; }
      getFilteredDraftStudents().forEach((item) => {
        draft.records[item.student.id] = 'A';
      });
      draft.dirty = true;
      renderTakeRows();
      updateTallyBar();
      toast('Marked all visible students Absent.', 'info');
    });
    $('#clearMarksBtn').addEventListener('click', () => {
      const allowed = takeMode === 'main' ? canEditDaily(takeDeptFilter, takeSemesterFilter) : canEditAttendance(draft.courseId);
      if (!allowed) { toast('Only CRs, Faculty, or Admin can edit attendance.', 'error'); return; }
      draft.records = {};
      draft.dirty = true;
      renderTakeRows();
      updateTallyBar();
    });
    $$('#takeModeToggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        takeMode = btn.dataset.takeMode === 'main' ? 'main' : 'subject';
        if (takeMode === 'main') {
          loadDailyIntoDraft($('#takeDateInput').value || draft.date || getTodayISO(), takeDeptFilter, takeSemesterFilter);
        } else if (draft.courseId) {
          loadSessionIntoDraft(draft.courseId, $('#takeDateInput').value || draft.date || getTodayISO(), getCourse(draft.courseId)?.defaultSlot);
        }
        renderTakeAttendance();
      });
    });
    $('#saveSessionBtn').addEventListener('click', saveCurrentSession);
    $('#focusRollCallBtn').addEventListener('click', openFocusMode);

    // Table row interactions in Take Attendance
    $('#takeAttendanceBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-set-status]');
      if (btn) {
        const row = btn.closest('tr');
        if (row) draft.activeRowIdx = Number(row.dataset.rowIdx || 0);
        setStudentMark(btn.dataset.sid, btn.dataset.setStatus, false);
        return;
      }
      const row = e.target.closest('tr[data-row-idx]');
      if (row) {
        draft.activeRowIdx = Number(row.dataset.rowIdx);
        $$('#takeAttendanceBody tr').forEach((tr) => tr.classList.toggle('active-row', tr === row));
      }
    });
    $('#takeAttendanceBody').addEventListener('input', (e) => {
      if (e.target.matches('[data-note-sid]')) {
        draft.notes[e.target.dataset.noteSid] = e.target.value;
        draft.dirty = true;
        updateTallyBar();
      }
    });

    // Focus modal buttons
    $$('.focus-btn').forEach((btn) => {
      btn.addEventListener('click', () => markInFocusMode(btn.dataset.status));
    });
    $('#focusPrevBtn').addEventListener('click', () => {
      focusIndex = Math.max(0, focusIndex - 1);
      renderFocusCard();
    });
    $('#focusNextBtn').addEventListener('click', () => {
      const list = getFilteredDraftStudents();
      focusIndex = Math.min(list.length - 1, focusIndex + 1);
      renderFocusCard();
    });

    // Register controls
    $('#registerCourseSelect').addEventListener('change', (e) => {
      state.activeCourseId = e.target.value;
      saveState(state);
      syncShellLabels();
      renderRegister();
    });
    $$('#registerViewToggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#registerViewToggle .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        registerSubView = btn.dataset.subview;
        renderRegister();
      });
    });
    $('#exportRegisterCsvBtn').addEventListener('click', () => {
      if (registerSubView === 'daily') exportDayAttendanceCsv();
      else exportCourseMatrixCsv($('#registerCourseSelect').value || state.activeCourseId);
    });
    $('#registerDailyDeptFilter')?.addEventListener('change', (e) => {
      registerDailyDept = e.target.value;
      renderRegister();
    });
    $('#registerDailySemFilter')?.addEventListener('change', (e) => {
      registerDailySem = e.target.value;
      renderRegister();
    });

    $('#view-register').addEventListener('click', async (e) => {
      const editDaily = e.target.closest('[data-edit-daily]');
      if (editDaily) {
        const d = (state.dailyAttendance || []).find((x) => x.id === editDaily.dataset.editDaily);
        if (!d) return;
        takeMode = 'main';
        takeDeptFilter = d.department || 'all';
        takeSemesterFilter = d.semester || 'all';
        loadDailyIntoDraft(d.date, takeDeptFilter, takeSemesterFilter);
        syncShellLabels();
        switchView('take');
        return;
      }
      const delDaily = e.target.closest('[data-delete-daily]');
      if (delDaily) {
        if (!isFaculty()) { toast('Only Faculty or Admin can delete Day Attendance.', 'error'); return; }
        const id = delDaily.dataset.deleteDaily;
        const d = (state.dailyAttendance || []).find((x) => x.id === id);
        if (!d || !confirm(`Delete Main Attendance (Day) record for ${formatShortDate(d.date)}?`)) return;
        if (isCloud()) {
          try { await backend.deleteDailyAttendance(id); } catch (err) { toast(`Delete failed: ${err.message || err}`, 'error'); return; }
        }
        state.dailyAttendance = state.dailyAttendance.filter((x) => x.id !== id);
        saveState(state);
        renderRegister();
        toast('Deleted Day Attendance record.', 'info');
        return;
      }
      const cell = e.target.closest('[data-cycle-sid]');
      if (cell) {
        const order = ['P', 'A', 'L', 'E'];
        const ses = state.sessions.find((s) => s.id === cell.dataset.cycleSes);
        if (!ses) return;
        if (!canEditAttendance(ses.courseId)) {
          toast('Only Faculty or an assigned Class CR can edit this course.', 'error');
          return;
        }
        const prev = ses.records[cell.dataset.cycleSid];
        const next = order[(order.indexOf(prev) + 1) % order.length];
        ses.records[cell.dataset.cycleSid] = next;
        ses.updatedAt = new Date().toISOString();
        if (isCloud()) {
          try {
            await backend.upsertSession(ses, auth.user?.id);
          } catch (err) {
            ses.records[cell.dataset.cycleSid] = prev;
            toast(`Failed to update cell: ${err.message || err}`, 'error');
            renderRegister();
            return;
          }
        }
        saveState(state);
        renderRegister();
        return;
      }

      const editSes = e.target.closest('[data-edit-session]');
      if (editSes) {
        const ses = state.sessions.find((s) => s.id === editSes.dataset.editSession);
        if (!ses) return;
        state.activeCourseId = ses.courseId;
        saveState(state);
        loadSessionIntoDraft(ses.courseId, ses.date, ses.slot);
        syncShellLabels();
        navigateTo('take');
        return;
      }

      const delSes = e.target.closest('[data-delete-session]');
      if (delSes) {
        if (!isFaculty()) {
          toast('Only Faculty can delete attendance sessions.', 'error');
          return;
        }
        const ses = state.sessions.find((s) => s.id === delSes.dataset.deleteSession);
        if (!ses) return;
        if (confirm(`Delete session on ${formatLongDate(ses.date)} (${ses.slot})?`)) {
          if (isCloud()) {
            try {
              await backend.deleteSession(ses.id);
            } catch (err) {
              toast(`Failed to delete session: ${err.message || err}`, 'error');
              return;
            }
          }
          state.sessions = state.sessions.filter((s) => s.id !== ses.id);
          saveState(state);
          renderRegister();
          toast('Session deleted.', 'info');
        }
      }
    });

    // Courses & Students management
    $('#addCourseBtn').addEventListener('click', () => openCourseModal(null));
    $('#addStudentBtn').addEventListener('click', () => openStudentModal(null));
    $('#bulkImportBtn').addEventListener('click', () => {
      if (!manageCourseId) {
        toast('Select or create a course first.', 'error');
        return;
      }
      $('#bulkCsvTextarea').value = '';
      updateBulkPreview();
      $('#bulkImportModal').classList.remove('hidden');
    });
    $('#bulkCsvTextarea').addEventListener('input', updateBulkPreview);
    $('#bulkCsvFileInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        $('#bulkCsvTextarea').value = String(reader.result || '');
        updateBulkPreview();
      };
      reader.readAsText(file);
    });
    $('#confirmBulkImportBtn').addEventListener('click', async () => {
      if (!isFaculty()) { toast('Faculty only.', 'error'); return; }
      const { parsed, skipped } = parseBulkLines($('#bulkCsvTextarea').value);
      if (!parsed.length) {
        toast('No valid new students to import.', 'error');
        return;
      }
      if (isCloud()) {
        try {
          await backend.bulkInsertStudents(manageCourseId, parsed);
        } catch (err) {
          toast(`Import failed: ${err.message || err}`, 'error');
          return;
        }
      }
      state.studentsByCourse[manageCourseId] = [...getEnrolledRoster(manageCourseId), ...parsed];
      saveState(state);
      $('#bulkImportModal').classList.add('hidden');
      renderCoursesView();
      toast(`Imported ${parsed.length} student(s)${skipped ? ` (${skipped} skipped)` : ''}.`, 'success');
    });

    $('#rosterSearchInput').addEventListener('input', renderCoursesView);

    $('#courseManageList').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('[data-edit-course]');
      if (editBtn) {
        e.stopPropagation();
        if (!isFaculty()) return;
        openCourseModal(editBtn.dataset.editCourse);
        return;
      }
      const delBtn = e.target.closest('[data-delete-course]');
      if (delBtn) {
        e.stopPropagation();
        if (!isFaculty()) return;
        const cid = delBtn.dataset.deleteCourse;
        const c = getCourse(cid);
        if (c && confirm(`Delete course "${c.code} — ${c.title}" and all its attendance history?`)) {
          if (isCloud()) {
            try {
              await backend.deleteCourse(cid);
            } catch (err) {
              toast(`Delete failed: ${err.message || err}`, 'error');
              return;
            }
          }
          state.courses = state.courses.filter((x) => x.id !== cid);
          delete state.studentsByCourse[cid];
          state.sessions = state.sessions.filter((s) => s.courseId !== cid);
          if (manageCourseId === cid) manageCourseId = state.courses[0]?.id || null;
          if (state.activeCourseId === cid) state.activeCourseId = state.courses[0]?.id || null;
          saveState(state);
          syncShellLabels();
          renderCoursesView();
          toast('Course deleted.', 'info');
        }
        return;
      }
      const card = e.target.closest('[data-select-course]');
      if (card) {
        manageCourseId = card.dataset.selectCourse;
        renderCoursesView();
      }
    });

    $('#rosterTableBody').addEventListener('click', async (e) => {
      const crBtn = e.target.closest('[data-toggle-cr]');
      if (crBtn) {
        if (!isFaculty()) { toast('Only Faculty or Admin can assign Class CRs.', 'error'); return; }
        const st = getRoster(manageCourseId).find((s) => s.id === crBtn.dataset.toggleCr);
        const course = getCourse(manageCourseId);
        if (!st || !course || !st.email) return;
        const email = st.email.trim().toLowerCase();
        const existingEd = getCourseEditors(manageCourseId).find((x) => (x.email || '').toLowerCase() === email);
        if (existingEd) {
          if (isCloud()) {
            try { await backend.removeCourseEditor(existingEd.id); }
            catch (err) { toast(`Could not remove CR: ${err.message || err}`, 'error'); return; }
          }
          state.courseEditorsByCourse[manageCourseId] = getCourseEditors(manageCourseId).filter((x) => x.id !== existingEd.id);
          saveState(state);
          renderCoursesView();
          toast(`Removed CR badge from ${st.name}.`, 'info');
        } else {
          let added = {
            id: createId('cr'),
            courseId: manageCourseId,
            crName: st.name,
            department: course.department || state.settings.department || '',
            semester: course.semester || 'Sem 5',
            email,
            role: 'cr',
          };
          if (isCloud()) {
            try {
              added = await backend.addCourseEditor(manageCourseId, { crName: st.name, department: added.department, semester: added.semester, email }, auth.user?.id);
            } catch (err) {
              toast(`Could not assign CR: ${err.message || err}`, 'error');
              return;
            }
          }
          if (!state.courseEditorsByCourse) state.courseEditorsByCourse = {};
          if (!state.courseEditorsByCourse[manageCourseId]) state.courseEditorsByCourse[manageCourseId] = [];
          state.courseEditorsByCourse[manageCourseId].push(added);
          saveState(state);
          renderCoursesView();
          toast(`Assigned ${st.name} as Class CR for ${course.code}!`, 'success');
        }
        return;
      }
      const editBtn = e.target.closest('[data-edit-student]');
      if (editBtn) {
        if (!isFaculty()) return;
        openStudentModal(editBtn.dataset.editStudent);
        return;
      }
      const delBtn = e.target.closest('[data-delete-student]');
      if (delBtn) {
        if (!isFaculty()) return;
        const sid = delBtn.dataset.deleteStudent;
        const st = getRoster(manageCourseId).find((s) => s.id === sid);
        if (st?.fromDirectory) {
          toast('Remove this student from Settings → Student Directory.', 'info');
          return;
        }
        if (st && confirm(`Remove ${st.name} (${st.roll}) from this course?`)) {
          if (isCloud()) {
            try {
              await backend.deleteStudent(sid);
            } catch (err) {
              toast(`Remove failed: ${err.message || err}`, 'error');
              return;
            }
          }
          state.studentsByCourse[manageCourseId] = getEnrolledRoster(manageCourseId).filter((s) => s.id !== sid);
          saveState(state);
          renderCoursesView();
          toast('Student removed.', 'info');
        }
      }
    });

    // Faculty & Subjects directory controls
    $('#facultySearchInput').addEventListener('input', renderFacultyView);
    $('#facultyDeptFilter').addEventListener('change', renderFacultyView);
    $('#facultyAddCourseBtn').addEventListener('click', () => openCourseModal(null));
    $('#facultyDirectoryGrid').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-course-from-fac]');
      if (editBtn && isFaculty()) {
        openCourseModal(editBtn.dataset.editCourseFromFac);
      }
    });

    $('#courseForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isFaculty()) { toast('Faculty only.', 'error'); return; }
      const editId = $('#courseEditId').value;
      const data = {
        code: $('#courseCodeInput').value.trim(),
        semester: $('#courseSemesterInput').value,
        department: $('#courseDeptInput').value.trim(),
        facultyName: $('#courseFacultyInput').value.trim(),
        facultyEmail: $('#courseFacultyEmailInput').value.trim().toLowerCase(),
        title: $('#courseTitleInput').value.trim(),
        room: $('#courseRoomInput').value.trim(),
        threshold: Math.max(1, Math.min(100, Number($('#courseThresholdInput').value) || 75)),
        schedule: $('#courseScheduleInput').value.trim(),
        credits: Number($('#courseCreditsInput').value) || 4,
      };
      let targetCourse;
      if (editId) {
        const existing = getCourse(editId);
        targetCourse = { ...existing, ...data };
      } else {
        targetCourse = { id: createId('crs'), defaultSlot: 'Lecture 1 (09:00)', ...data };
      }
      if (isCloud()) {
        try {
          await backend.upsertCourse(targetCourse, auth.user?.id);
        } catch (err) {
          toast(`Save failed: ${err.message || err}`, 'error');
          return;
        }
      }
      if (editId) {
        const idx = state.courses.findIndex((c) => c.id === editId);
        if (idx !== -1) state.courses[idx] = targetCourse;
        toast('Course updated.', 'success');
      } else {
        state.courses.push(targetCourse);
        state.studentsByCourse[targetCourse.id] = [];
        if (!state.courseEditorsByCourse) state.courseEditorsByCourse = {};
        state.courseEditorsByCourse[targetCourse.id] = [];
        manageCourseId = targetCourse.id;
        if (!state.activeCourseId) state.activeCourseId = targetCourse.id;
        let linked = 0;
        try { linked = await syncDirectoryToCourse(targetCourse); } catch { /* non-blocking */ }
        toast(`Added ${targetCourse.code}${linked ? ` & linked ${linked} student(s) from Directory` : ''}.`, 'success');
      }
      saveState(state);
      $('#courseModal').classList.add('hidden');
      syncShellLabels();
      if (currentView === 'faculty') renderFacultyView();
      else renderCoursesView();
    });

    $('#studentForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isFaculty()) { toast('Faculty only.', 'error'); return; }
      const editId = $('#studentEditId').value;
      const data = {
        roll: $('#studentRollInput').value.trim(),
        name: $('#studentNameInput').value.trim(),
        email: $('#studentEmailInput').value.trim(),
        year: $('#studentYearInput').value.trim(),
      };
      const roster = getEnrolledRoster(manageCourseId);
      let targetStudent;
      if (editId) {
        const existing = roster.find((s) => s.id === editId);
        if (!existing) { toast('Edit this student under Settings → Student Directory.', 'info'); return; }
        targetStudent = { ...existing, ...data };
      } else {
        if (roster.some((s) => s.roll.toLowerCase() === data.roll.toLowerCase())) {
          toast('A student with this roll number already exists in this course.', 'error');
          return;
        }
        targetStudent = { id: createId('stu'), ...data };
      }
      if (isCloud()) {
        try {
          await backend.upsertStudent(manageCourseId, targetStudent);
        } catch (err) {
          toast(`Save failed: ${err.message || err}`, 'error');
          return;
        }
      }
      if (editId) {
        const idx = roster.findIndex((s) => s.id === editId);
        if (idx !== -1) roster[idx] = targetStudent;
        toast('Student updated.', 'success');
      } else {
        roster.push(targetStudent);
        state.studentsByCourse[manageCourseId] = roster;
        toast(`Added ${data.name}.`, 'success');
      }
      saveState(state);
      $('#studentModal').classList.add('hidden');
      renderCoursesView();
    });

    // Reports controls
    $('#reportCourseSelect').addEventListener('change', (e) => {
      state.activeCourseId = e.target.value;
      saveState(state);
      syncShellLabels();
      renderReports();
    });
    ['#reportFromDate', '#reportToDate', '#reportFilterStatus'].forEach((sel) => {
      $(sel).addEventListener('change', renderReports);
    });
    $('#clearReportFiltersBtn').addEventListener('click', () => {
      $('#reportFromDate').value = '';
      $('#reportToDate').value = '';
      $('#reportFilterStatus').value = 'all';
      renderReports();
    });
    $('#exportSummaryCsvBtn').addEventListener('click', exportReportSummaryCsv);
    $('#printReportBtn').addEventListener('click', () => window.print());

    // Settings — Campus GPS Geofence
    $('#useCurrentGpsBtn').addEventListener('click', async () => {
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      const btn = $('#useCurrentGpsBtn');
      btn.disabled = true;
      btn.textContent = 'Reading GPS...';
      try {
        const coords = await getCurrentPositionFresh();
        $('#settingCampusLat').value = coords.latitude.toFixed(6);
        $('#settingCampusLng').value = coords.longitude.toFixed(6);
        toast(`Captured campus GPS (±${Math.round(coords.accuracy)} m accuracy). Click Save Campus GPS.`, 'success');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Use My Current Location';
      }
    });
    $('#campusGpsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      const latRaw = $('#settingCampusLat').value.trim();
      const lngRaw = $('#settingCampusLng').value.trim();
      const radius = Math.max(20, Math.min(5000, Number($('#settingCampusRadius').value) || 200));
      const updated = {
        ...state.settings,
        campusLat: latRaw !== '' ? Number(latRaw) : null,
        campusLng: lngRaw !== '' ? Number(lngRaw) : null,
        campusRadiusM: radius,
      };
      if (isCloud()) {
        try {
          await backend.saveSettings(updated);
        } catch (err) {
          toast(`Failed to save campus GPS: ${err.message || err}`, 'error');
          return;
        }
      }
      state.settings = updated;
      saveState(state);
      renderSettings();
      updateVerifyGeofencePill();
      toast('Campus GPS geofence saved!', 'success');
    });

    // Verify Check-In (GPS + Live Camera) controls
    $$('#verifyTabToggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopLiveCamera();
        verifyTab = btn.dataset.verifyTab;
        renderVerifyView();
      });
    });
    $('#verifyDeptFilter')?.addEventListener('change', (e) => {
      verifyDeptFilter = e.target.value;
      syncVerifyCourseSelectors();
      loadVerifyDeskData();
    });
    $('#verifySemFilter')?.addEventListener('change', (e) => {
      verifySemFilter = e.target.value;
      syncVerifyCourseSelectors();
      loadVerifyDeskData();
    });
    $('#verifyCourseSelect').addEventListener('change', loadVerifyDeskData);
    $('#stuVerifyDeptFilter')?.addEventListener('change', (e) => {
      stuVerifyDeptFilter = e.target.value;
      syncVerifyCourseSelectors();
      populateStudentCheckinRoster();
    });
    $('#stuVerifySemFilter')?.addEventListener('change', (e) => {
      stuVerifySemFilter = e.target.value;
      syncVerifyCourseSelectors();
      populateStudentCheckinRoster();
    });
    $('#stuCheckinCourse').addEventListener('change', populateStudentCheckinRoster);

    $('#startCheckinBtn').addEventListener('click', async () => {
      const courseId = $('#verifyCourseSelect').value;
      const course = getCourse(courseId);
      if (!course) { toast('Select a course first.', 'error'); return; }
      if (!canEditAttendance(courseId)) { toast('Only Faculty or an assigned CR can start check-in.', 'error'); return; }
      const date = $('#verifyDateInput').value || getTodayISO();
      const mins = Number($('#verifyDurationSelect').value) || 10;
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const newSes = {
        id: createId('chk'),
        courseId,
        date,
        slot: course.defaultSlot || 'Lecture 1 (09:00)',
        code,
        expiresAt: new Date(Date.now() + mins * 60000).toISOString(),
        isActive: true,
        requireGps: $('#verifyRequireGps').checked,
        requireCamera: $('#verifyRequireCam').checked,
        campusLat: hasCampusGps() ? Number(state.settings.campusLat) : null,
        campusLng: hasCampusGps() ? Number(state.settings.campusLng) : null,
        campusRadiusM: Number(state.settings.campusRadiusM) || 200,
        createdAt: new Date().toISOString(),
      };
      if (isCloud()) {
        try {
          activeCheckinSession = await backend.createCheckinSession(newSes, auth.user?.id);
        } catch (err) {
          toast(`Could not start check-in: ${err.message || err}`, 'error');
          return;
        }
      } else {
        if (!Array.isArray(state.checkinSessions)) state.checkinSessions = [];
        state.checkinSessions.unshift(newSes);
        activeCheckinSession = newSes;
        saveState(state);
      }
      verifySubmissions = [];
      renderVerifyDesk();
      toast(`Live check-in started! Code: ${code}`, 'success');
    });

    $('#copyCheckinLinkBtn').addEventListener('click', async () => {
      if (!activeCheckinSession) return;
      const url = `${window.location.origin}${window.location.pathname}?checkin=${encodeURIComponent(activeCheckinSession.code)}&course=${encodeURIComponent(activeCheckinSession.courseId)}`;
      try {
        await navigator.clipboard.writeText(url);
        toast('Copied student check-in link!', 'success');
      } catch {
        prompt('Copy this student check-in link:', url);
      }
    });
    $('#refreshSubmissionsBtn').addEventListener('click', loadVerifyDeskData);
    $('#closeCheckinBtn').addEventListener('click', async () => {
      if (!activeCheckinSession) return;
      if (isCloud()) {
        try {
          await backend.closeCheckinSession(activeCheckinSession.id);
        } catch (err) {
          toast(`Could not close session: ${err.message || err}`, 'error');
          return;
        }
      } else {
        const localSes = (state.checkinSessions || []).find((s) => s.id === activeCheckinSession.id);
        if (localSes) localSes.isActive = false;
        saveState(state);
      }
      activeCheckinSession.isActive = false;
      renderVerifyDesk();
      toast('Check-in session closed.', 'info');
    });

    $('#approveAllVerifiedBtn').addEventListener('click', async () => {
      const courseId = $('#verifyCourseSelect')?.value || activeCheckinSession?.courseId;
      if (!canEditAttendance(courseId)) { toast('Only CRs, Faculty, or Admin can approve attendance.', 'error'); return; }
      const toApprove = verifySubmissions.filter((s) => s.status === 'pending' && s.withinGeofence);
      if (!toApprove.length) {
        toast('No pending students inside the campus geofence.', 'info');
        return;
      }
      for (const s of toApprove) {
        await handleReviewSubmission(s.id, 'approved');
      }
      toast(`Approved ${toApprove.length} GPS-verified student(s)!`, 'success');
    });

    $('#verifyQueueGrid').addEventListener('click', (e) => {
      const viewBtn = e.target.closest('[data-view-proof]');
      if (viewBtn) return openProofModal(viewBtn.dataset.viewProof);
      const revBtn = e.target.closest('[data-review-sub]');
      if (revBtn) handleReviewSubmission(revBtn.dataset.reviewSub, revBtn.dataset.reviewStatus);
    });
    $('#proofModalActions').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-modal-review]');
      if (!btn) return;
      await handleReviewSubmission(btn.dataset.modalReview, btn.dataset.status);
      $('#proofModal').classList.add('hidden');
    });

    // Student Self Check-In: GPS Capture
    $('#captureGpsBtn').addEventListener('click', async () => {
      const stEl = $('#stuGpsStatus');
      stEl.className = 'verify-status-line';
      stEl.textContent = 'Requesting high-accuracy live GPS...';
      try {
        const coords = await getCurrentPositionFresh();
        stuCapture.lat = coords.latitude;
        stuCapture.lng = coords.longitude;
        stuCapture.accuracyM = coords.accuracy;
        if (hasCampusGps()) {
          const dist = haversineMeters(coords.latitude, coords.longitude, Number(state.settings.campusLat), Number(state.settings.campusLng));
          stuCapture.distanceM = dist;
          const radius = Number(state.settings.campusRadiusM) || 200;
          stuCapture.withinGeofence = dist <= radius;
          if (stuCapture.withinGeofence) {
            stEl.className = 'verify-status-line ok';
            stEl.textContent = `Inside Campus · ${formatDist(dist)} from center (accuracy ±${Math.round(coords.accuracy)} m)`;
          } else {
            stEl.className = 'verify-status-line bad';
            stEl.textContent = `Outside Campus · ${formatDist(dist)} away (allowed: ${radius} m, accuracy ±${Math.round(coords.accuracy)} m)`;
          }
          if (coords.accuracy > 120) {
            stEl.className = 'verify-status-line warn';
            stEl.textContent += ' — Coarse GPS signal detected; step closer to a window.';
          }
        } else {
          stuCapture.distanceM = null;
          stuCapture.withinGeofence = false;
          stEl.className = 'verify-status-line warn';
          stEl.textContent = `GPS captured (${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}, ±${Math.round(coords.accuracy)} m). Campus coordinates not set yet.`;
        }
      } catch (err) {
        stEl.className = 'verify-status-line bad';
        stEl.textContent = err.message;
      }
    });

    // Student Self Check-In: Live Camera Capture (No gallery uploads!)
    $('#openCameraBtn').addEventListener('click', async () => {
      const camStatus = $('#stuCamStatus');
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        camStatus.className = 'verify-status-line bad';
        camStatus.textContent = 'Live camera API is unavailable in this browser (requires HTTPS).';
        return;
      }
      try {
        stopLiveCamera();
        cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
        const video = $('#liveCameraVideo');
        video.srcObject = cameraStream;
        $('#cameraStage').classList.remove('hidden');
        $('#photoPreviewStage').classList.add('hidden');
        $('#openCameraBtn').classList.add('hidden');
        $('#snapPhotoBtn').classList.remove('hidden');
        $('#retakePhotoBtn').classList.add('hidden');
        camStatus.className = 'verify-status-line';
        camStatus.textContent = 'Live camera active — center your face and click Capture Photo.';
      } catch (err) {
        camStatus.className = 'verify-status-line bad';
        camStatus.textContent = `Camera permission blocked or unavailable: ${err.message || err}`;
      }
    });

    $('#snapPhotoBtn').addEventListener('click', () => {
      const video = $('#liveCameraVideo');
      if (!video || !video.videoWidth) return;
      const canvas = $('#captureCanvas');
      const targetW = 480;
      const targetH = Math.round((video.videoHeight / video.videoWidth) * targetW);
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');

      // Mirror snapshot to match front-camera preview
      ctx.save();
      ctx.translate(targetW, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, targetW, targetH);
      ctx.restore();

      // Burn anti-spoof live watermark strip across bottom of image
      const course = getCourse($('#stuCheckinCourse').value);
      const stu = getMergedRosterForCourse($('#stuCheckinCourse').value).find((s) => s.id === $('#stuCheckinStudent').value);
      const code = $('#stuCheckinCode').value.trim() || '------';
      const ts = new Date().toLocaleString();
      const distTxt = stuCapture.distanceM !== null ? `${formatDist(stuCapture.distanceM)}` : 'GPS N/A';

      ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
      ctx.fillRect(0, targetH - 44, targetW, 44);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 12px Inter, Arial, sans-serif';
      ctx.fillText(`${stu ? stu.roll + ' · ' + stu.name : 'Student'} | ${course ? course.code : ''} | PIN ${code}`, 10, targetH - 25);
      ctx.fillStyle = stuCapture.withinGeofence ? '#6ee7b7' : '#fcd34d';
      ctx.font = '11px Inter, Arial, sans-serif';
      ctx.fillText(`${ts} | Dist: ${distTxt}${stuCapture.accuracyM !== null ? ' (±' + Math.round(stuCapture.accuracyM) + 'm)' : ''}`, 10, targetH - 9);

      stuCapture.photoDataUrl = canvas.toDataURL('image/jpeg', 0.72);
      stopLiveCamera();
      $('#capturedPhotoPreview').src = stuCapture.photoDataUrl;
      $('#photoPreviewStage').classList.remove('hidden');
      $('#retakePhotoBtn').classList.remove('hidden');
      $('#openCameraBtn').classList.add('hidden');
      const camStatus = $('#stuCamStatus');
      camStatus.className = 'verify-status-line ok';
      camStatus.textContent = 'Watermarked live selfie captured!';
    });

    $('#retakePhotoBtn').addEventListener('click', () => {
      stuCapture.photoDataUrl = '';
      $('#photoPreviewStage').classList.add('hidden');
      $('#retakePhotoBtn').classList.add('hidden');
      $('#openCameraBtn').click();
    });

    // Student Self Check-In: Submit
    $('#submitCheckinBtn').addEventListener('click', async () => {
      const courseId = $('#stuCheckinCourse').value;
      const studentId = $('#stuCheckinStudent').value;
      const code = $('#stuCheckinCode').value.trim();
      const resultEl = $('#stuCheckinResult');
      resultEl.classList.add('hidden');

      if (!courseId || !studentId || code.length !== 6) {
        toast('Select your course, your name, and enter the 6-digit code.', 'error');
        return;
      }
      const stuList = getMergedRosterForCourse(courseId);
      let stu = stuList.find((s) => s.id === studentId);
      if (!stu) { toast('Student not found in roster.', 'error'); return; }
      // Ensure directory students exist in course roster before saving check-in proof (FK safe)
      if (stu.fromDirectory) {
        const enrolledStu = { id: createId('stu'), roll: stu.roll, name: stu.name, email: stu.email || '', year: stu.year || '' };
        if (isCloud()) {
          try {
            await backend.upsertStudent(courseId, enrolledStu);
          } catch (err) {
            // If non-faculty/student RLS blocks auto-enroll, surface a clear note
            toast(`Note: Ask Faculty/Admin to enroll ${stu.roll} in this course roster first.`, 'error');
            return;
          }
        }
        if (!state.studentsByCourse[courseId]) state.studentsByCourse[courseId] = [];
        state.studentsByCourse[courseId].push(enrolledStu);
        saveState(state);
        stu = enrolledStu;
      }

      let targetSes = null;
      if (isCloud()) {
        if (!auth.user) {
          toast('Please sign in first to submit attendance verification.', 'error');
          openAuthModal();
          return;
        }
        try {
          targetSes = await backend.findActiveCheckinByCode(courseId, code);
        } catch (err) {
          toast(`Lookup failed: ${err.message || err}`, 'error');
          return;
        }
      } else {
        targetSes = (state.checkinSessions || []).find(
          (s) => s.courseId === courseId && s.code === code && s.isActive && new Date(s.expiresAt).getTime() > Date.now()
        );
      }

      if (!targetSes || new Date(targetSes.expiresAt).getTime() <= Date.now()) {
        resultEl.className = 'auth-error';
        resultEl.textContent = 'Invalid or expired check-in code for this course.';
        resultEl.classList.remove('hidden');
        return;
      }
      if (targetSes.requireGps && stuCapture.lat === null) {
        toast('Please capture your Live GPS location first.', 'error');
        return;
      }
      if (targetSes.requireCamera && !stuCapture.photoDataUrl) {
        toast('Please capture a live camera selfie first.', 'error');
        return;
      }

      // Recalculate distance against the session's snapshot coordinates if present
      let dist = stuCapture.distanceM;
      let inside = stuCapture.withinGeofence;
      if (targetSes.campusLat !== null && targetSes.campusLng !== null && stuCapture.lat !== null) {
        dist = haversineMeters(stuCapture.lat, stuCapture.lng, targetSes.campusLat, targetSes.campusLng);
        inside = dist <= (targetSes.campusRadiusM || 200);
      }

      const submission = {
        id: createId('sub'),
        checkinSessionId: targetSes.id,
        courseId,
        studentId: stu.id,
        studentRoll: stu.roll,
        studentName: stu.name,
        lat: stuCapture.lat,
        lng: stuCapture.lng,
        accuracyM: stuCapture.accuracyM,
        distanceM: dist,
        withinGeofence: Boolean(inside),
        photoDataUrl: stuCapture.photoDataUrl,
        codeEntered: code,
        status: 'pending',
        createdAt: new Date().toISOString(),
      };

      try {
        $('#submitCheckinBtn').disabled = true;
        if (isCloud()) {
          await backend.submitCheckin(submission, auth.user.id);
        } else {
          if (!Array.isArray(state.checkinSubmissions)) state.checkinSubmissions = [];
          const dupIdx = state.checkinSubmissions.findIndex((x) => x.checkinSessionId === targetSes.id && x.studentId === stu.id);
          if (dupIdx !== -1) state.checkinSubmissions[dupIdx] = submission;
          else state.checkinSubmissions.unshift(submission);
          saveState(state);
        }
        resultEl.className = 'auth-success';
        resultEl.textContent = inside
          ? `Verification submitted! You are inside campus (${formatDist(dist)}). Waiting for Faculty/CR approval.`
          : `Verification submitted! Flagged as ${dist !== null ? formatDist(dist) + ' away from campus' : 'outside/no GPS'} for Faculty/CR review.`;
        resultEl.classList.remove('hidden');
        toast('Check-in proof submitted for review!', 'success');
      } catch (err) {
        resultEl.className = 'auth-error';
        resultEl.textContent = err.message || 'Could not submit verification.';
        resultEl.classList.remove('hidden');
      } finally {
        $('#submitCheckinBtn').disabled = false;
      }
    });

    // Settings controls
    $('#settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isCloud() && !isAdmin()) { toast('Only Admin can update settings.', 'error'); return; }
      const updated = {
        ...state.settings,
        institution: $('#settingInstitution').value.trim() || 'My College',
        department: $('#settingDepartment').value.trim(),
        term: $('#settingTerm').value.trim(),
        instructor: $('#settingInstructor').value.trim(),
        defaultThreshold: Math.max(1, Math.min(100, Number($('#settingThreshold').value) || 75)),
        lateWeight: Number($('#settingLateWeight').value),
        excusedPolicy: $('#settingExcusedPolicy').value,
      };
      if (isCloud()) {
        try {
          await backend.saveSettings(updated);
        } catch (err) {
          toast(`Failed to save cloud settings: ${err.message || err}`, 'error');
          return;
        }
      }
      state.settings = updated;
      saveState(state);
      syncShellLabels();
      toast('Settings saved.', 'success');
    });

    // Show/hide toggle for all password fields
    document.addEventListener('click', (e) => {
      const eye = e.target.closest('[data-toggle-pwd]');
      if (!eye) return;
      const input = $(`#${eye.dataset.togglePwd}`);
      if (!input) return;
      const isHidden = input.type === 'password';
      input.type = isHidden ? 'text' : 'password';
      eye.textContent = isHidden ? 'Hide' : 'Show';
    });

    // Change My Secret Password button (available to every signed-in Admin, Faculty, CR, and Student)
    $('#changeMyPasswordBtn')?.addEventListener('click', () => {
      if (!isCloud() || !auth.user) return;
      $('#resetPwdModalTitle').textContent = 'Change My Secret Password';
      $('#resetPwdError').classList.add('hidden');
      $('#newPwdInput').value = '';
      $('#confirmPwdInput').value = '';
      $('#resetPwdModal').classList.remove('hidden');
    });

    // Cloud Auth, Sync, CR Management & Admin Role Events
    $('#authActionBtn').addEventListener('click', async () => {
      if (!isCloud()) {
        navigateTo('settings');
        setTimeout(() => $('#cfgSupabaseUrl')?.focus(), 80);
        toast('Enter your Supabase URL & anon key below to connect.', 'info');
        return;
      }
      if (auth.user) {
        await backend.signOut();
        auth.user = null;
        auth.profile = null;
        auth.role = 'anon';
        auth.crCourseIds = [];
        syncShellLabels();
        renderCurrentView();
        toast('Signed out.', 'info');
      } else {
        openAuthModal();
      }
    });

    $('#cloudSyncBtn').addEventListener('click', () => syncFromCloud(true));

    $$('#authPortalPicker .portal-btn').forEach((btn) => {
      btn.addEventListener('click', () => setAuthPortal(btn.dataset.portal));
    });

    $$('#authModeToggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => setAuthMode(btn.dataset.authMode));
    });

    $('#authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isCloud()) {
        $('#authErrorBox').textContent = 'Connect a Supabase project first under Settings -> Cloud Database.';
        $('#authErrorBox').classList.remove('hidden');
        return;
      }
      const errBox = $('#authErrorBox');
      const okBox = $('#authSuccessBox');
      errBox.classList.add('hidden');
      okBox.classList.add('hidden');
      const email = $('#authEmailInput').value.trim();
      const password = $('#authPasswordInput').value;
      const fullName = $('#authNameInput').value.trim();
      $('#authSubmitBtn').disabled = true;

      try {
        // Enforce personal @gmail.com login
        if (!/^[^@\s]+@gmail\.com$/i.test(email)) {
          throw new Error('Please use your personal Gmail address (@gmail.com) — not a college email.');
        }

        // Verify separate common portal password server-side for Faculty & Student portals
        if (auth.portal === 'faculty' || auth.portal === 'student') {
          const portalCode = ($('#authPortalPasscodeInput')?.value || '').trim();
          if (!portalCode) {
            throw new Error(`Please enter the ${auth.portal === 'faculty' ? 'Faculty' : 'Student'} common password.`);
          }
          const okCode = await backend.verifyPortalPasscode(auth.portal, portalCode);
          if (!okCode) {
            throw new Error(`Incorrect ${auth.portal === 'faculty' ? 'Faculty' : 'Student'} common password. Check with your Admin.`);
          }
        }

        if (auth.mode === 'signup') {
          if (auth.portal === 'admin') {
            throw new Error('Admin accounts cannot be self-registered.');
          }
          const reqRole = auth.portal === 'faculty' ? 'faculty' : 'student';
          const department = $('#authDeptInput').value.trim();
          const semester = reqRole === 'faculty'
            ? $('#authFacSemInput').value.trim()
            : $('#authStuSemInput').value;
          const subject = reqRole === 'faculty' ? $('#authSubjectInput').value.trim() : '';
          const rollNo = reqRole === 'student' ? $('#authRollInput').value.trim() : '';
          if (!fullName) throw new Error('Please enter your full name.');
          if (!department) throw new Error('Please enter your department.');
          if (reqRole === 'faculty' && !subject) throw new Error('Please enter the subject(s) you teach.');

          const res = await backend.signUp(email, password, fullName, reqRole, {
            department,
            semester,
            subject,
            rollNo,
          });
          if (res.session) {
            auth.user = res.user;
            $('#authModal').classList.add('hidden');
            await syncFromCloud(true);
          } else {
            okBox.textContent = `${reqRole === 'faculty' ? 'Faculty' : 'Student / CR'} account created! Confirm your Gmail, then wait for Admin approval.`;
            okBox.classList.remove('hidden');
          }
        } else {
          const res = await backend.signIn(email, password);
          const access = await backend.loadUserAccess(res.user);
          const actualRole = access.role || 'student';

          // Enforce separate login portal matching
          if (auth.portal === 'admin' && actualRole !== 'admin') {
            await backend.signOut();
            throw new Error('This account is not an Admin account. Please use Faculty Login or Student / CR Login.');
          }
          const isPendingFaculty = access.status !== 'approved' && access.profile?.requested_role === 'faculty';
          if (auth.portal === 'faculty' && actualRole !== 'faculty' && actualRole !== 'admin' && !isPendingFaculty) {
            await backend.signOut();
            throw new Error('This account is registered as a Student (Class CRs also sign in under Student / CR Login).');
          }
          if (auth.portal === 'student' && actualRole === 'admin') {
            await backend.signOut();
            throw new Error('This is an Admin account. Please use the Admin Login portal.');
          }
          if (auth.portal === 'student' && actualRole === 'faculty') {
            await backend.signOut();
            throw new Error('This is a Faculty account. Please use the Faculty Login portal.');
          }

          auth.user = res.user;
          $('#authModal').classList.add('hidden');
          await syncFromCloud(true);
        }
      } catch (err) {
        errBox.textContent = err.message || 'Authentication failed.';
        errBox.classList.remove('hidden');
      } finally {
        $('#authSubmitBtn').disabled = false;
      }
    });

    $('#forgotPasswordBtn').addEventListener('click', async () => {
      if (!isCloud()) {
        toast('Connect Supabase first to reset cloud passwords.', 'info');
        return;
      }
      const email = $('#authEmailInput').value.trim();
      const errBox = $('#authErrorBox');
      const okBox = $('#authSuccessBox');
      errBox.classList.add('hidden');
      okBox.classList.add('hidden');
      if (!email) {
        errBox.textContent = 'Enter your college email above first, then click Forgot password?';
        errBox.classList.remove('hidden');
        $('#authEmailInput').focus();
        return;
      }
      try {
        $('#forgotPasswordBtn').disabled = true;
        await backend.resetPassword(email);
        okBox.textContent = `Password reset link sent to ${email}! Check your inbox (and spam folder).`;
        okBox.classList.remove('hidden');
      } catch (err) {
        errBox.textContent = err.message || 'Could not send reset email.';
        errBox.classList.remove('hidden');
      } finally {
        $('#forgotPasswordBtn').disabled = false;
      }
    });

    $('#resetPwdForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const p1 = $('#newPwdInput').value;
      const p2 = $('#confirmPwdInput').value;
      const errEl = $('#resetPwdError');
      errEl.classList.add('hidden');
      if (p1.length < 6) {
        errEl.textContent = 'Password must be at least 6 characters.';
        errEl.classList.remove('hidden');
        return;
      }
      if (p1 !== p2) {
        errEl.textContent = 'Passwords do not match.';
        errEl.classList.remove('hidden');
        return;
      }
      try {
        $('#resetPwdSubmitBtn').disabled = true;
        await backend.updatePassword(p1);
        $('#resetPwdModal').classList.add('hidden');
        $('#newPwdInput').value = '';
        $('#confirmPwdInput').value = '';
        toast('Password updated! You are signed in.', 'success');
        await syncFromCloud(false);
      } catch (err) {
        errEl.textContent = err.message || 'Could not update password.';
        errEl.classList.remove('hidden');
      } finally {
        $('#resetPwdSubmitBtn').disabled = false;
      }
    });

    $('#manageCrsBtn').addEventListener('click', openCrModal);
    $('#crQuickPickSelect')?.addEventListener('change', (e) => {
      const sid = e.target.value;
      if (!sid) return;
      const st = getRoster(manageCourseId).find((s) => s.id === sid);
      if (!st) return;
      $('#crNameInput').value = st.name || '';
      $('#crEmailInput').value = st.email || '';
      if (st.year) {
        const semSel = $('#crSemesterInput');
        if (Array.from(semSel.options).some((o) => o.value === st.year)) semSel.value = st.year;
      }
    });
    $('#crDeptFilter').addEventListener('change', renderCrList);
    $('#addCrForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isFaculty() || !manageCourseId) return;
      const department = $('#crDeptInput').value.trim();
      const semester = $('#crSemesterInput').value;
      const crName = $('#crNameInput').value.trim();
      const email = $('#crEmailInput').value.trim().toLowerCase();
      if (!department || !crName || !email) {
        toast('Please enter department, CR name, and college email.', 'error');
        return;
      }
      const existing = getCourseEditors(manageCourseId);
      if (existing.some((x) => x.email.toLowerCase() === email)) {
        toast('This email is already assigned as a CR for this course.', 'error');
        return;
      }
      let added = { id: createId('cr'), courseId: manageCourseId, crName, department, semester, email, role: 'cr' };
      if (isCloud()) {
        try {
          added = await backend.addCourseEditor(manageCourseId, { crName, department, semester, email }, auth.user?.id);
        } catch (err) {
          toast(`Could not assign CR: ${err.message || err}`, 'error');
          return;
        }
      }
      if (!state.courseEditorsByCourse) state.courseEditorsByCourse = {};
      if (!state.courseEditorsByCourse[manageCourseId]) state.courseEditorsByCourse[manageCourseId] = [];
      state.courseEditorsByCourse[manageCourseId].push(added);
      saveState(state);
      $('#crNameInput').value = '';
      $('#crEmailInput').value = '';
      renderCrList();
      renderCoursesView();
      toast(`Added ${crName} (${department}) as Class CR.`, 'success');
    });
    $('#crListContainer').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-revoke-cr]');
      if (!btn || !isFaculty()) return;
      const edId = btn.dataset.revokeCr;
      if (isCloud()) {
        try {
          await backend.removeCourseEditor(edId);
        } catch (err) {
          toast(`Could not remove CR: ${err.message || err}`, 'error');
          return;
        }
      }
      state.courseEditorsByCourse[manageCourseId] = getCourseEditors(manageCourseId).filter((x) => x.id !== edId);
      saveState(state);
      renderCrList();
      renderCoursesView();
      toast('Class CR removed.', 'info');
    });

    $('#cloudConfigForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      if (!backend) {
        toast('Supabase adapter failed to load.', 'error');
        return;
      }
      const url = $('#cfgSupabaseUrl').value.trim();
      const key = $('#cfgSupabaseKey').value.trim();
      if (!url || !key) {
        toast('Please enter both Supabase URL and Anon Key.', 'error');
        return;
      }
      const ok = backend.saveBrowserConfig(url, key);
      auth.cloudEnabled = ok;
      if (!ok) {
        toast('Could not initialize Supabase SDK. Check your internet connection and URL.', 'error');
        return;
      }
      toast('Connected to Supabase! Sign in to sync.', 'success');
      await bindCloudSession();
      renderSettings();
      syncShellLabels();
      if (!auth.user) openAuthModal();
    });

    $('#disconnectCloudBtn').addEventListener('click', async () => {
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      if (!backend) return;
      if (auth.user) {
        try { await backend.signOut(); } catch { /* ignore */ }
      }
      backend.saveBrowserConfig('', '');
      auth.cloudEnabled = false;
      auth.user = null;
      auth.profile = null;
      auth.role = 'local';
      auth.crCourseIds = [];
      state = loadState();
      syncShellLabels();
      renderCurrentView();
      toast('Switched back to Local Mode.', 'info');
    });

    $('#pushLocalToCloudBtn').addEventListener('click', async () => {
      if (!isCloud() || !isAdmin()) { toast('Admin only.', 'error'); return; }
      if (!confirm('Upload your current browser courses, students, and sessions to Supabase? Existing rows with matching IDs will be updated.')) return;
      try {
        await backend.pushLocalStateToCloud(loadState(), auth.user?.id);
        await syncFromCloud(false);
        toast('Uploaded local data to Supabase!', 'success');
      } catch (err) {
        toast(`Upload failed: ${err.message || err}`, 'error');
      }
    });

    $('#checkApprovalBtn').addEventListener('click', () => syncFromCloud(true));
    $('#gateSignOutBtn').addEventListener('click', async () => {
      if (isCloud()) await backend.signOut();
      auth.user = null;
      auth.profile = null;
      auth.role = 'anon';
      auth.status = 'none';
      auth.crCourseIds = [];
      syncShellLabels();
      renderCurrentView();
      toast('Signed out.', 'info');
    });

    $$('#adminStatusFilters .pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $$('#adminStatusFilters .pill').forEach((p) => p.classList.toggle('active', p === pill));
        adminStatusFilter = pill.dataset.adminFilter;
        renderAdminProfilesTable();
      });
    });

    $('#portalPasscodeForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isCloud() || !isAdmin()) { toast('Admin only.', 'error'); return; }
      const fCode = $('#cfgFacultyPasscode').value.trim();
      const sCode = $('#cfgStudentPasscode').value.trim();
      if (!fCode && !sCode) {
        toast('Enter a new Faculty or Student common password to save.', 'info');
        return;
      }
      if (fCode && sCode && fCode === sCode) {
        toast('Faculty and Student common passwords MUST be different!', 'error');
        return;
      }
      try {
        $('#savePasscodesBtn').disabled = true;
        if (fCode) await backend.setPortalPasscode('faculty', fCode);
        if (sCode) await backend.setPortalPasscode('student', sCode);
        $('#cfgFacultyPasscode').value = '';
        $('#cfgStudentPasscode').value = '';
        toast('Portal common passwords saved securely (bcrypt hashed)!', 'success');
        loadPortalPasscodeStatus();
      } catch (err) {
        toast(`Could not save portal password: ${err.message || err}`, 'error');
      } finally {
        $('#savePasscodesBtn').disabled = false;
      }
    });

    $('#refreshProfilesBtn').addEventListener('click', loadAdminProfiles);
    $('#adminProfilesBody').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-set-user-status]');
      if (!btn || !isAdmin()) return;
      const pid = btn.dataset.setUserStatus;
      const newStatus = btn.dataset.status;
      try {
        await backend.updateUserStatus(pid, newStatus);
        const label = newStatus === 'approved' ? 'approved' : 'rejected / revoked';
        toast(`User ${label}.`, newStatus === 'approved' ? 'success' : 'info');
        loadAdminProfiles();
      } catch (err) {
        toast(`Failed to update approval: ${err.message || err}`, 'error');
      }
    });
    $('#adminProfilesBody').addEventListener('change', async (e) => {
      const sel = e.target.closest('[data-set-user-role]');
      if (!sel || !isAdmin()) return;
      const pid = sel.dataset.setUserRole;
      const newRole = sel.value;
      try {
        await backend.updateUserRole(pid, newRole);
        toast(`Updated user role to ${newRole}.`, 'success');
        loadAdminProfiles();
      } catch (err) {
        toast(`Failed to update role: ${err.message || err}`, 'error');
        loadAdminProfiles();
      }
    });

    $('#exportJsonBtn').addEventListener('click', () => {
      downloadFile(`easyroll_backup_${getTodayISO()}.json`, JSON.stringify(state, null, 2), 'application/json');
      toast('Exported JSON backup.', 'success');
    });
    $('#importJsonInput').addEventListener('change', (e) => {
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || ''));
          if (!Array.isArray(parsed.courses) || !parsed.studentsByCourse || !Array.isArray(parsed.sessions)) {
            throw new Error('Invalid format');
          }
          state = parsed;
          manageCourseId = state.activeCourseId || state.courses[0]?.id || null;
          saveState(state);
          applyTheme(state.settings?.theme || 'light');
          syncShellLabels();
          if (state.activeCourseId) loadSessionIntoDraft(state.activeCourseId, getTodayISO(), getCourse(state.activeCourseId)?.defaultSlot);
          renderCurrentView();
          toast('Backup restored successfully.', 'success');
        } catch {
          toast('Invalid JSON backup file.', 'error');
        }
      };
      reader.readAsText(file);
    });
    $('#resetDemoBtn').addEventListener('click', () => {
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      if (confirm('Replace current data with the sample college demo dataset?')) {
        state = buildDemoState();
        manageCourseId = state.activeCourseId;
        saveState(state);
        applyTheme(state.settings.theme);
        syncShellLabels();
        loadSessionIntoDraft(state.activeCourseId, getTodayISO(), getCourse(state.activeCourseId)?.defaultSlot);
        renderCurrentView();
        toast('Demo data restored.', 'success');
      }
    });
    $('#clearAllDataBtn').addEventListener('click', () => {
      if (isCloud() && !isAdmin()) { toast('Admin only.', 'error'); return; }
      if (confirm('Permanently delete ALL courses, students, and attendance records from this browser?')) {
        state = buildEmptyState();
        manageCourseId = null;
        draft.courseId = null;
        draft.records = {};
        draft.notes = {};
        saveState(state);
        syncShellLabels();
        renderCurrentView();
        toast('All local data cleared.', 'info');
      }
    });

    // Global keyboard shortcuts (Take Attendance & Focus Mode)
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';

      // Escape closes open modals
      if (e.key === 'Escape') {
        $$('.modal-overlay:not(.hidden)').forEach((m) => m.classList.add('hidden'));
        return;
      }

      // Ctrl/Cmd + S saves session when on Take Attendance
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && currentView === 'take') {
        e.preventDefault();
        saveCurrentSession();
        return;
      }

      if (inInput || e.ctrlKey || e.metaKey || e.altKey) return;

      const focusOpen = !$('#focusModal').classList.contains('hidden');
      const k = e.key.toLowerCase();

      if (focusOpen) {
        if (k === 'p') markInFocusMode('P');
        else if (k === 'a') markInFocusMode('A');
        else if (k === 'l') markInFocusMode('L');
        else if (k === 'e') markInFocusMode('E');
        else if (e.key === 'ArrowLeft') { focusIndex = Math.max(0, focusIndex - 1); renderFocusCard(); }
        else if (e.key === 'ArrowRight') {
          const list = getFilteredDraftStudents();
          focusIndex = Math.min(list.length - 1, focusIndex + 1);
          renderFocusCard();
        }
        return;
      }

      if (currentView !== 'take') return;
      const list = getFilteredDraftStudents();
      if (!list.length) return;

      if (e.key === 'ArrowDown' || k === 'j') {
        e.preventDefault();
        draft.activeRowIdx = Math.min(list.length - 1, draft.activeRowIdx + 1);
        renderTakeRows();
        const activeRow = $('#takeAttendanceBody tr.active-row');
        activeRow?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp' || k === 'k') {
        e.preventDefault();
        draft.activeRowIdx = Math.max(0, draft.activeRowIdx - 1);
        renderTakeRows();
        const activeRow = $('#takeAttendanceBody tr.active-row');
        activeRow?.scrollIntoView({ block: 'nearest' });
      } else if (['p', 'a', 'l', 'e'].includes(k)) {
        if (!canEditAttendance(draft.courseId)) return;
        const sid = list[draft.activeRowIdx]?.student.id;
        if (sid) setStudentMark(sid, k.toUpperCase(), true);
      }
    });
  }

  // ================= Verify Check-In (GPS + Live Camera) =================
  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function hasCampusGps() {
    return (
      state.settings.campusLat !== null &&
      state.settings.campusLat !== undefined &&
      state.settings.campusLat !== '' &&
      state.settings.campusLng !== null &&
      state.settings.campusLng !== undefined &&
      state.settings.campusLng !== ''
    );
  }

  function formatDist(m) {
    if (m === null || m === undefined || Number.isNaN(Number(m))) return '—';
    const num = Number(m);
    return num >= 1000 ? `${(num / 1000).toFixed(2)} km` : `${Math.round(num)} m`;
  }

  function formatCodeDisplay(code) {
    const s = String(code || '');
    return s.length === 6 ? `${s.slice(0, 3)} ${s.slice(3)}` : s;
  }

  function stopLiveCamera() {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    const video = $('#liveCameraVideo');
    if (video) video.srcObject = null;
    $('#cameraStage')?.classList.add('hidden');
    $('#snapPhotoBtn')?.classList.add('hidden');
    if (!stuCapture.photoDataUrl) {
      $('#openCameraBtn')?.classList.remove('hidden');
    }
  }

  function stopCheckinTimer() {
    if (checkinTimerHandle) {
      clearInterval(checkinTimerHandle);
      checkinTimerHandle = null;
    }
  }

  function startCheckinTimer() {
    stopCheckinTimer();
    const tick = () => {
      if (!activeCheckinSession) return stopCheckinTimer();
      const ms = new Date(activeCheckinSession.expiresAt).getTime() - Date.now();
      const el = $('#activeCheckinTimer');
      if (!el) return;
      if (ms <= 0 || !activeCheckinSession.isActive) {
        el.textContent = activeCheckinSession.isActive ? 'Code expired' : 'Session closed';
        el.className = 'checkin-timer expired';
        stopCheckinTimer();
        return;
      }
      const totalSec = Math.ceil(ms / 1000);
      const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
      const ss = String(totalSec % 60).padStart(2, '0');
      el.textContent = `${mm}:${ss} remaining`;
      el.className = 'checkin-timer';
    };
    tick();
    checkinTimerHandle = setInterval(tick, 1000);
  }

  function getCurrentPositionFresh() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('GPS geolocation is not supported in this browser.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve(pos.coords),
        (err) => {
          if (err.code === 1) reject(new Error('Location permission denied. Allow GPS access in browser settings.'));
          else if (err.code === 2) reject(new Error('GPS signal unavailable. Try stepping near a window.'));
          else reject(new Error('GPS timed out. Please try again.'));
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    });
  }

  function updateVerifyGeofencePill() {
    const pill = $('#verifyGeofencePill');
    if (!pill) return;
    if (hasCampusGps()) {
      pill.className = 'verify-geofence-pill configured';
      pill.textContent = `Campus GPS Active · ${state.settings.campusRadiusM || 200} m radius`;
    } else {
      pill.className = 'verify-geofence-pill';
      pill.textContent = 'Campus GPS: Not set (configure in Settings)';
    }
  }

  function getMergedRosterForCourse(courseId) {
    return getRoster(courseId).sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));
  }

  function formatCourseOptionLabel(c) {
    const meta = [c.department, c.semester].filter(Boolean).join(' · ');
    return `${c.code} — ${c.title}${meta ? ' (' + meta + ')' : ''}`;
  }

  function syncVerifyCourseSelectors() {
    const allDepts = getAllDepartments();
    const baseSems = ['Sem 1', 'Sem 2', 'Sem 3', 'Sem 4', 'Sem 5', 'Sem 6', 'Sem 7', 'Sem 8'];
    const extraSems = state.courses.map((c) => (c.semester || '').trim()).filter((s) => s && !baseSems.includes(s));
    const allSems = [...baseSems, ...new Set(extraSems)];
    const deptHtml = `<option value="all">All Departments</option>` + allDepts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
    const semHtml = `<option value="all">All Semesters</option>` + allSems.map((s) => {
      const m = s.match(/^Sem\s+(\d+)$/i);
      return `<option value="${esc(s)}">${m ? 'Semester ' + m[1] : esc(s)}</option>`;
    }).join('');

    // Desk filters + course selector
    const vd = $('#verifyDeptFilter');
    const vs = $('#verifySemFilter');
    const vc = $('#verifyCourseSelect');
    if (vd) { vd.innerHTML = deptHtml; vd.value = allDepts.includes(verifyDeptFilter) ? verifyDeptFilter : 'all'; verifyDeptFilter = vd.value; }
    if (vs) { vs.innerHTML = semHtml; vs.value = allSems.includes(verifySemFilter) ? verifySemFilter : 'all'; verifySemFilter = vs.value; }
    if (vc) {
      const prev = vc.value;
      const filtered = state.courses.filter((c) => {
        if (verifyDeptFilter !== 'all' && (c.department || '') !== verifyDeptFilter) return false;
        if (verifySemFilter !== 'all' && (c.semester || '') !== verifySemFilter) return false;
        return true;
      });
      const pool = filtered.length ? filtered : state.courses;
      vc.innerHTML = pool.length
        ? pool.map((c) => `<option value="${esc(c.id)}">${esc(formatCourseOptionLabel(c))}</option>`).join('')
        : '<option value="">No courses available</option>';
      if (pool.some((c) => c.id === prev)) vc.value = prev;
      else if (state.activeCourseId && pool.some((c) => c.id === state.activeCourseId)) vc.value = state.activeCourseId;
      else if (pool[0]) vc.value = pool[0].id;
    }

    // Student check-in filters + course selector
    const sd = $('#stuVerifyDeptFilter');
    const ss = $('#stuVerifySemFilter');
    const sc = $('#stuCheckinCourse');
    if (sd) { sd.innerHTML = deptHtml; sd.value = allDepts.includes(stuVerifyDeptFilter) ? stuVerifyDeptFilter : 'all'; stuVerifyDeptFilter = sd.value; }
    if (ss) { ss.innerHTML = semHtml; ss.value = allSems.includes(stuVerifySemFilter) ? stuVerifySemFilter : 'all'; stuVerifySemFilter = ss.value; }
    if (sc) {
      const prevS = sc.value;
      const filteredS = state.courses.filter((c) => {
        if (stuVerifyDeptFilter !== 'all' && (c.department || '') !== stuVerifyDeptFilter) return false;
        if (stuVerifySemFilter !== 'all' && (c.semester || '') !== stuVerifySemFilter) return false;
        return true;
      });
      const poolS = filteredS.length ? filteredS : state.courses;
      sc.innerHTML = poolS.length
        ? poolS.map((c) => `<option value="${esc(c.id)}">${esc(formatCourseOptionLabel(c))}</option>`).join('')
        : '<option value="">No courses available</option>';
      if (poolS.some((c) => c.id === prevS)) sc.value = prevS;
      else if (state.activeCourseId && poolS.some((c) => c.id === state.activeCourseId)) sc.value = state.activeCourseId;
      else if (poolS[0]) sc.value = poolS[0].id;
    }
  }

  function populateStudentCheckinRoster() {
    const cid = $('#stuCheckinCourse')?.value;
    const sel = $('#stuCheckinStudent');
    if (!sel) return;
    const roster = cid ? getMergedRosterForCourse(cid) : [];
    sel.innerHTML = roster.length
      ? roster
          .map((st) => `<option value="${esc(st.id)}">${esc(st.roll)} — ${esc(st.name)}${st.fromDirectory ? ' (Directory)' : ''}</option>`)
          .join('')
      : '<option value="">No students found — add students in Settings or Courses</option>';
    // Auto-match signed-in user email if found
    if (auth.user?.email) {
      const match = roster.find((st) => (st.email || '').toLowerCase() === auth.user.email.toLowerCase());
      if (match) sel.value = match.id;
    }
  }

  async function loadVerifyDeskData() {
    const cid = $('#verifyCourseSelect')?.value || state.activeCourseId || state.courses[0]?.id;
    if (!cid) {
      activeCheckinSession = null;
      verifySubmissions = [];
      renderVerifyDesk();
      return;
    }
    if (isCloud() && auth.user) {
      try {
        const list = await backend.fetchCheckinSessions(cid);
        activeCheckinSession = list.find((s) => s.isActive && new Date(s.expiresAt).getTime() > Date.now()) || list[0] || null;
        verifySubmissions = activeCheckinSession ? await backend.fetchCheckinSubmissions(activeCheckinSession.id) : [];
      } catch (err) {
        toast(`Could not load check-in data: ${err.message || err}`, 'error');
      }
    } else {
      const list = (state.checkinSessions || []).filter((s) => s.courseId === cid).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      activeCheckinSession = list.find((s) => s.isActive && new Date(s.expiresAt).getTime() > Date.now()) || list[0] || null;
      verifySubmissions = activeCheckinSession
        ? (state.checkinSubmissions || []).filter((x) => x.checkinSessionId === activeCheckinSession.id)
        : [];
    }
    renderVerifyDesk();
  }

  function renderVerifyDesk() {
    const box = $('#activeCheckinBox');
    const courseId = $('#verifyCourseSelect')?.value || activeCheckinSession?.courseId;
    const canManage = canEditAttendance(courseId);

    if (!activeCheckinSession) {
      box.classList.add('hidden');
      stopCheckinTimer();
    } else {
      box.classList.remove('hidden');
      const course = getCourse(activeCheckinSession.courseId);
      $('#activeCheckinCode').textContent = formatCodeDisplay(activeCheckinSession.code);
      $('#activeCheckinMeta').innerHTML = `<strong>${esc(course?.code || '')}</strong> · ${esc(formatShortDate(activeCheckinSession.date))} (${esc(activeCheckinSession.slot)}) · ${activeCheckinSession.requireGps ? 'GPS ON' : 'GPS Optional'} · ${activeCheckinSession.requireCamera ? 'Camera ON' : 'Camera Optional'}`;
      $('#closeCheckinBtn').disabled = !canManage || !activeCheckinSession.isActive;
      startCheckinTimer();
    }

    const approved = verifySubmissions.filter((s) => s.status === 'approved').length;
    const pending = verifySubmissions.filter((s) => s.status === 'pending').length;
    $('#verifyQueueCount').textContent = `${verifySubmissions.length} submission${verifySubmissions.length === 1 ? '' : 's'} (${pending} pending · ${approved} approved)`;

    const grid = $('#verifyQueueGrid');
    if (!verifySubmissions.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><strong>No student submissions yet</strong>Start a live check-in session and share the 6-digit code or student link.</div>`;
      return;
    }

    grid.innerHTML = verifySubmissions
      .map((sub) => {
        const gpsBadge =
          sub.distanceM !== null && sub.distanceM !== undefined
            ? sub.withinGeofence
              ? `<span class="badge badge-success">Inside · ${esc(formatDist(sub.distanceM))}</span>`
              : `<span class="badge badge-danger">Outside · ${esc(formatDist(sub.distanceM))}</span>`
            : `<span class="badge badge-neutral">No GPS</span>`;
        const statusBadge =
          sub.status === 'approved'
            ? `<span class="badge badge-success">Approved</span>`
            : sub.status === 'rejected'
              ? `<span class="badge badge-danger">Rejected</span>`
              : `<span class="badge badge-warning">Pending</span>`;
        const photoHtml = sub.photoDataUrl
          ? `<img src="${sub.photoDataUrl}" alt="Live selfie of ${esc(sub.studentName)}" />`
          : `<span class="sub-no-photo">No camera photo</span>`;
        const accText = sub.accuracyM !== null && sub.accuracyM !== undefined ? `±${Math.round(sub.accuracyM)} m` : '';
        const timeText = sub.createdAt ? new Date(sub.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        return `
          <div class="sub-card ${esc(sub.status)}">
            <button type="button" class="sub-photo-btn" data-view-proof="${esc(sub.id)}" title="Click to enlarge proof">${photoHtml}</button>
            <div class="sub-body">
              <div class="sub-head">
                <div>
                  <div class="sub-name">${esc(sub.studentName)}</div>
                  <div class="sub-roll">${esc(sub.studentRoll)} · ${esc(timeText)}</div>
                </div>
                ${statusBadge}
              </div>
              <div class="sub-meta">
                ${gpsBadge}
                ${accText ? `<span>Acc: ${esc(accText)}</span>` : ''}
                <span>PIN: ${esc(sub.codeEntered)}</span>
              </div>
              ${
                canManage
                  ? `<div class="sub-actions">
                      <button type="button" class="btn btn-primary btn-sm" data-review-sub="${esc(sub.id)}" data-review-status="approved" ${sub.status === 'approved' ? 'disabled' : ''}>Approve</button>
                      <button type="button" class="btn btn-secondary btn-sm" data-review-sub="${esc(sub.id)}" data-review-status="rejected" ${sub.status === 'rejected' ? 'disabled' : ''}>Reject</button>
                    </div>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');
  }

  async function renderVerifyView() {
    updateVerifyGeofencePill();
    syncVerifyCourseSelectors();
    const canDesk = !isCloud() || isFaculty() || auth.crCourseIds.length > 0;
    if (!canDesk && verifyTab === 'desk') verifyTab = 'student';

    $$('#verifyTabToggle .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.verifyTab === verifyTab);
      if (b.dataset.verifyTab === 'desk') b.classList.toggle('hidden', !canDesk);
    });
    $('#verifyDeskPanel').classList.toggle('hidden', verifyTab !== 'desk');
    $('#verifyStudentPanel').classList.toggle('hidden', verifyTab !== 'student');

    if (!$('#verifyDateInput').value) $('#verifyDateInput').value = getTodayISO();
    if (state.activeCourseId && getCourse(state.activeCourseId)) {
      if (!$('#verifyCourseSelect').value) $('#verifyCourseSelect').value = state.activeCourseId;
      if (!$('#stuCheckinCourse').value) $('#stuCheckinCourse').value = state.activeCourseId;
    }

    if (verifyTab === 'desk') {
      await loadVerifyDeskData();
    } else {
      populateStudentCheckinRoster();
    }
  }

  async function markStudentVerifiedPresent(sub) {
    if (!activeCheckinSession) return;
    const courseId = activeCheckinSession.courseId;
    const date = activeCheckinSession.date;
    const slot = activeCheckinSession.slot;
    let ses = state.sessions.find((s) => s.courseId === courseId && s.date === date && s.slot === slot);
    const remark = sub.distanceM !== null && sub.distanceM !== undefined
      ? `Verified GPS (${formatDist(sub.distanceM)}) + Live Selfie`
      : 'Verified via Live Check-In';

    if (ses) {
      ses.records = { ...(ses.records || {}), [sub.studentId]: 'P' };
      ses.notes = { ...(ses.notes || {}), [sub.studentId]: remark };
      ses.updatedAt = new Date().toISOString();
    } else {
      ses = {
        id: createId('ses'),
        courseId,
        date,
        slot,
        topic: 'GPS + Live Camera Verified Session',
        records: { [sub.studentId]: 'P' },
        notes: { [sub.studentId]: remark },
        updatedAt: new Date().toISOString(),
      };
      state.sessions.push(ses);
    }

    if (isCloud()) {
      await backend.upsertSession(ses, auth.user?.id);
    }
    saveState(state);
  }

  async function handleReviewSubmission(subId, newStatus) {
    const sub = verifySubmissions.find((x) => x.id === subId);
    if (!sub) return;
    if (!canEditAttendance(sub.courseId)) {
      toast('Only Faculty or assigned CR can review check-ins.', 'error');
      return;
    }
    if (isCloud()) {
      try {
        await backend.reviewCheckinSubmission(subId, newStatus, auth.user?.id);
      } catch (err) {
        toast(`Review failed: ${err.message || err}`, 'error');
        return;
      }
    }
    sub.status = newStatus;
    if (!isCloud()) {
      const idx = (state.checkinSubmissions || []).findIndex((x) => x.id === subId);
      if (idx !== -1) state.checkinSubmissions[idx].status = newStatus;
      saveState(state);
    }
    if (newStatus === 'approved') {
      try {
        await markStudentVerifiedPresent(sub);
      } catch (err) {
        toast(`Approved proof, but attendance sync failed: ${err.message || err}`, 'error');
      }
    }
    renderVerifyDesk();
    toast(`${sub.studentName} ${newStatus === 'approved' ? 'approved & marked Present' : 'rejected'}.`, newStatus === 'approved' ? 'success' : 'info');
  }

  function openProofModal(subId) {
    const sub = verifySubmissions.find((x) => x.id === subId);
    if (!sub) return;
    $('#proofModalTitle').textContent = `${sub.studentName} (${sub.studentRoll})`;
    $('#proofModalSubtitle').textContent = `Submitted ${sub.createdAt ? new Date(sub.createdAt).toLocaleString() : ''} · Status: ${sub.status.toUpperCase()}`;
    $('#proofPhotoWrap').innerHTML = sub.photoDataUrl
      ? `<img src="${sub.photoDataUrl}" alt="Verification proof" />`
      : `<div class="empty-state" style="color:#cbd5e1;">No camera photo attached.</div>`;
    const mapLink =
      sub.lat !== null && sub.lng !== null
        ? `<a href="https://www.google.com/maps?q=${encodeURIComponent(sub.lat + ',' + sub.lng)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-text);font-weight:600;">Open on Google Maps ↗</a>`
        : '—';
    $('#proofMetaDetails').innerHTML = `
      <div><strong>Distance from Campus:</strong> ${sub.distanceM !== null ? esc(formatDist(sub.distanceM)) : '—'}</div>
      <div><strong>Geofence Status:</strong> ${sub.distanceM !== null ? (sub.withinGeofence ? '<span style="color:var(--present);font-weight:700;">Inside Campus</span>' : '<span style="color:var(--absent);font-weight:700;">Outside Campus</span>') : 'Not recorded'}</div>
      <div><strong>GPS Accuracy:</strong> ${sub.accuracyM !== null ? '±' + Math.round(sub.accuracyM) + ' m' : '—'}</div>
      <div><strong>PIN Entered:</strong> ${esc(sub.codeEntered)}</div>
      <div style="grid-column:1/-1;"><strong>Coordinates:</strong> ${sub.lat !== null ? `${sub.lat.toFixed(6)}, ${sub.lng.toFixed(6)} · ${mapLink}` : '—'}</div>
    `;
    const canManage = canEditAttendance(sub.courseId);
    $('#proofModalActions').innerHTML = canManage
      ? `<button type="button" class="btn btn-secondary" data-close="proofModal">Close</button>
         <button type="button" class="btn btn-danger btn-sm" data-modal-review="${esc(sub.id)}" data-status="rejected">Reject</button>
         <button type="button" class="btn btn-primary btn-sm" data-modal-review="${esc(sub.id)}" data-status="approved">Approve &amp; Mark Present</button>`
      : `<button type="button" class="btn btn-secondary" data-close="proofModal">Close</button>`;
    $('#proofModal').classList.remove('hidden');
  }

  // ================= Initialize =================
  // Capture URL recovery/error flags BEFORE Supabase JS parses & clears the URL hash
  const INITIAL_HASH = window.location.hash || '';
  const INITIAL_SEARCH = window.location.search || '';
  const IS_RECOVERY_URL = /type=recovery/i.test(INITIAL_HASH) || /type=recovery/i.test(INITIAL_SEARCH);
  let recoveryModalShown = false;

  function showResetPasswordModal() {
    if (recoveryModalShown) return;
    recoveryModalShown = true;
    $('#authModal')?.classList.add('hidden');
    $('#resetPwdError')?.classList.add('hidden');
    $('#resetPwdModal')?.classList.remove('hidden');
  }

  function showAuthUrlErrorIfAny() {
    const hashParams = new URLSearchParams(INITIAL_HASH.replace(/^#/, ''));
    const searchParams = new URLSearchParams(INITIAL_SEARCH);
    const errDesc = hashParams.get('error_description') || searchParams.get('error_description');
    if (errDesc) {
      openAuthModal('admin');
      const errBox = $('#authErrorBox');
      if (errBox) {
        errBox.textContent = errDesc.replace(/\+/g, ' ');
        errBox.classList.remove('hidden');
      }
      toast(errDesc.replace(/\+/g, ' '), 'error');
    }
  }

  async function bindCloudSession() {
    if (!backend || !backend.isConfigured()) {
      auth.cloudEnabled = false;
      auth.role = 'local';
      return;
    }
    auth.cloudEnabled = true;

    // Register auth listener FIRST so PASSWORD_RECOVERY is never missed!
    backend.onAuthStateChange((event, session) => {
      auth.user = session?.user || null;
      if (event === 'PASSWORD_RECOVERY') {
        showResetPasswordModal();
        return;
      }
      if (!auth.user && isCloud()) {
        auth.role = 'anon';
        auth.crCourseIds = [];
        syncShellLabels();
        renderCurrentView();
      }
    });

    try {
      const session = await backend.getSession();
      auth.user = session?.user || null;
      if (auth.user) {
        await syncFromCloud(false);
        if (IS_RECOVERY_URL) {
          showResetPasswordModal();
        }
      } else {
        auth.role = 'anon';
        auth.crCourseIds = [];
        if (IS_RECOVERY_URL) {
          showResetPasswordModal();
        } else {
          showAuthUrlErrorIfAny();
        }
      }
    } catch (err) {
      console.warn('Easy Roll cloud init:', err);
      auth.role = 'anon';
    }
  }

  async function init() {
    if (!state.settings?.institution || state.settings.institution === 'Apex Institute of Technology') {
      state.settings.institution = 'National Institute of Electronics and Information Technology';
      saveState(state);
    }
    applyTheme(state.settings?.theme || 'light');
    if (backend && backend.init()) {
      auth.cloudEnabled = true;
    }
    bindEvents();
    await bindCloudSession();
    syncShellLabels();
    if (draft.courseId) {
      loadSessionIntoDraft(draft.courseId, getTodayISO(), getCourse(draft.courseId)?.defaultSlot);
    }

    // Support direct student check-in link (?checkin=CODE&course=ID)
    const params = new URLSearchParams(window.location.search);
    const linkCode = params.get('checkin');
    const linkCourse = params.get('course');
    if (linkCode) {
      verifyTab = 'student';
      navigateTo('verify');
      if (linkCourse && getCourse(linkCourse)) {
        $('#stuCheckinCourse').value = linkCourse;
        populateStudentCheckinRoster();
      }
      $('#stuCheckinCode').value = linkCode.slice(0, 6);
    } else {
      renderDashboard();
    }

    initPwaInstall();
  }

  // ================= Progressive Web App (Install & Service Worker) =================
  let deferredInstallPrompt = null;

  function isStandaloneMode() {
    return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function initPwaInstall() {
    const installBtn = $('#installAppBtn');
    if (installBtn && isStandaloneMode()) {
      installBtn.classList.add('hidden');
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (installBtn && !isStandaloneMode()) {
        installBtn.classList.remove('hidden');
      }
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      if (installBtn) installBtn.classList.add('hidden');
      toast('Easy Roll installed on your device!', 'success');
    });

    if (installBtn) {
      installBtn.addEventListener('click', async () => {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          const { outcome } = await deferredInstallPrompt.userChoice;
          deferredInstallPrompt = null;
          if (outcome === 'accepted') installBtn.classList.add('hidden');
          return;
        }
        const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
        if (isIos) {
          toast('On iPhone/iPad: tap Share (↑) in Safari, then "Add to Home Screen".', 'info');
        } else {
          toast('Open your browser menu (⋮) and choose "Install Easy Roll" or "Add to Home screen".', 'info');
        }
      });
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service worker registration skipped:', err);
      });
    }
  }

  init();
})();
