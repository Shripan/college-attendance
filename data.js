/* ==========================================================
   Easy Roll — Storage Layer & Realistic College Demo Dataset
   ========================================================== */

const STORAGE_KEY = 'rollcall_college_attendance_v1';

function isoDaysAgo(daysAgo) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

function getTodayISO() {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  return d.toISOString().slice(0, 10);
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Deterministic PRNG so demo data looks realistic and consistent */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildDemoState() {
  const rand = mulberry32(202612);

  const settings = {
    institution: 'National Institute of Electronics and Information Technology',
    department: 'Computer Science & Engineering',
    term: 'Fall 2026',
    instructor: 'Dr. Ananya Kulkarni',
    defaultThreshold: 75,
    lateWeight: 1,
    excusedPolicy: 'exclude',
    campusLat: null,
    campusLng: null,
    campusRadiusM: 200,
    theme: 'light',
  };

  const courses = [
    {
      id: 'c_dsa',
      code: 'CS-301',
      semester: 'Sem 5',
      department: 'Computer Science & Engineering',
      facultyName: 'Dr. Ananya Kulkarni',
      facultyEmail: 'ananya.kulkarni@apex.edu',
      title: 'Data Structures & Algorithms',
      room: 'Room 304, Block B',
      schedule: 'Mon, Wed, Fri · 09:00',
      credits: 4,
      threshold: 75,
      defaultSlot: 'Lecture 1 (09:00)',
    },
    {
      id: 'c_dbms',
      code: 'CS-304',
      semester: 'Sem 5',
      department: 'Computer Science & Engineering',
      facultyName: 'Prof. Rajesh Mehta',
      facultyEmail: 'rajesh.mehta@apex.edu',
      title: 'Database Management Systems',
      room: 'Room 212, Block A',
      schedule: 'Tue, Thu · 10:15',
      credits: 4,
      threshold: 75,
      defaultSlot: 'Lecture 2 (10:15)',
    },
    {
      id: 'c_prob',
      code: 'MA-202',
      semester: 'Sem 3',
      department: 'Mathematics & Humanities',
      facultyName: 'Dr. Meera Iyer',
      facultyEmail: 'meera.iyer@apex.edu',
      title: 'Probability & Statistics',
      room: 'Hall 108, Main Wing',
      schedule: 'Mon, Thu · 11:30',
      credits: 3,
      threshold: 75,
      defaultSlot: 'Lecture 3 (11:30)',
    },
    {
      id: 'c_oslab',
      code: 'CS-307L',
      semester: 'Sem 5',
      department: 'Computer Science & Engineering',
      facultyName: 'Dr. Ananya Kulkarni',
      facultyEmail: 'ananya.kulkarni@apex.edu',
      title: 'Operating Systems Lab',
      room: 'Systems Lab 4',
      schedule: 'Wed, Fri · 15:30',
      credits: 2,
      threshold: 80,
      defaultSlot: 'Lab Session (15:30)',
    },
  ];

  const baseRoster = [
    ['CS26001', 'Aarav Sharma', 'aarav.sharma@apex.edu', '3rd Year', 0.96],
    ['CS26002', 'Maya Patel', 'maya.patel@apex.edu', '3rd Year', 0.92],
    ['CS26003', 'Ethan Brooks', 'ethan.brooks@apex.edu', '3rd Year', 0.88],
    ['CS26004', 'Sofia Hernandez', 'sofia.hernandez@apex.edu', '3rd Year', 0.95],
    ['CS26005', 'Rohan Verma', 'rohan.verma@apex.edu', '3rd Year', 0.62],
    ['CS26006', 'Chloe Kim', 'chloe.kim@apex.edu', '3rd Year', 0.91],
    ['CS26007', 'Noah Al-Mansoor', 'noah.almansoor@apex.edu', '3rd Year', 0.84],
    ['CS26008', 'Priya Nair', 'priya.nair@apex.edu', '3rd Year', 0.98],
    ['CS26009', 'Lucas Bennett', 'lucas.bennett@apex.edu', '3rd Year', 0.68],
    ['CS26010', 'Diya Menon', 'diya.menon@apex.edu', '3rd Year', 0.89],
    ['CS26011', 'Daniel Okafor', 'daniel.okafor@apex.edu', '3rd Year', 0.86],
    ['CS26012', 'Hannah Lindqvist', 'hannah.lindqvist@apex.edu', '3rd Year', 0.93],
    ['CS26013', 'Kabir Joshi', 'kabir.joshi@apex.edu', '3rd Year', 0.58],
    ['CS26014', 'Amira Hassan', 'amira.hassan@apex.edu', '3rd Year', 0.90],
    ['CS26015', 'Liam O\'Connor', 'liam.oconnor@apex.edu', '3rd Year', 0.78],
    ['CS26016', 'Sneha Reddy', 'sneha.reddy@apex.edu', '3rd Year', 0.94],
    ['CS26017', 'Mateo Silva', 'mateo.silva@apex.edu', '3rd Year', 0.72],
    ['CS26018', 'Zoe Tan', 'zoe.tan@apex.edu', '3rd Year', 0.91],
  ];

  const studentsByCourse = {};
  const studentReliability = {};

  courses.forEach((course, ci) => {
    const subset = ci === 3 ? baseRoster.slice(0, 14) : baseRoster;
    studentsByCourse[course.id] = subset.map((row, idx) => {
      const id = `s_${course.id}_${idx + 1}`;
      const prefix = course.code.startsWith('MA') ? 'MA26' : 'CS26';
      studentReliability[id] = Math.max(0.48, Math.min(0.99, row[4] + (rand() - 0.5) * 0.14));
      return {
        id,
        roll: `${prefix}${String(idx + 1).padStart(3, '0')}`,
        name: row[1],
        email: row[2],
        year: row[3],
      };
    });
  });

  const topicsByCourse = {
    c_dsa: [
      'Asymptotic Complexity & Recurrences',
      'Linked Lists & Pointer Patterns',
      'Stacks, Queues & Monotonic Deques',
      'Binary Search Trees & Traversals',
      'AVL Tree Rotations',
      'Heaps & Priority Queues',
      'Hash Tables & Collision Handling',
      'Graph Representations (BFS & DFS)',
      'Topological Sort',
      'Dijkstra Shortest Path',
      'Minimum Spanning Trees (Kruskal)',
    ],
    c_dbms: [
      'ER Modeling & Cardinality',
      'Relational Algebra Basics',
      'SQL Joins & Subqueries',
      'Window Functions & CTEs',
      'Functional Dependencies & 3NF',
      'BCNF Decomposition',
      'B+ Tree Indexing Internals',
      'Transactions & ACID Properties',
      'Concurrency Control & Locking',
      'Query Optimization Plans',
    ],
    c_prob: [
      'Conditional Probability & Bayes Theorem',
      'Discrete Random Variables',
      'Binomial & Poisson Distributions',
      'Continuous Distributions & PDFs',
      'Normal Approximation',
      'Joint Distributions & Covariance',
      'Central Limit Theorem',
      'Maximum Likelihood Estimation',
      'Confidence Intervals',
      'Hypothesis Testing (t-test)',
    ],
    c_oslab: [
      'Lab 1: Linux Shell & Process Inspection',
      'Lab 2: fork(), exec() & wait()',
      'Lab 3: Inter-Process Pipes',
      'Lab 4: POSIX Threads & Mutexes',
      'Lab 5: Producer-Consumer Problem',
      'Lab 6: CPU Scheduling Simulator',
      'Lab 7: Paging & TLB Benchmark',
      'Lab 8: File System Inodes',
    ],
  };

  const sessionOffsets = {
    c_dsa: [24, 22, 19, 17, 15, 12, 10, 8, 5, 3, 1],
    c_dbms: [23, 20, 16, 14, 11, 9, 7, 4, 2, 0], // one session taken today!
    c_prob: [25, 21, 18, 15, 13, 10, 8, 5, 3, 1],
    c_oslab: [22, 19, 15, 12, 8, 5, 3, 1],
  };

  const sessions = [];

  courses.forEach((course) => {
    const offsets = sessionOffsets[course.id];
    const topics = topicsByCourse[course.id];
    const roster = studentsByCourse[course.id];

    offsets.forEach((daysAgo, i) => {
      const date = isoDaysAgo(daysAgo);
      const records = {};
      const notes = {};

      roster.forEach((st) => {
        const p = studentReliability[st.id];
        const r = rand();
        if (r < p) {
          records[st.id] = 'P';
        } else if (r < p + 0.06) {
          records[st.id] = 'L';
          if (rand() < 0.35) notes[st.id] = 'Arrived 10 min late';
        } else if (r < p + 0.10) {
          records[st.id] = 'E';
          notes[st.id] = rand() < 0.5 ? 'Medical certificate' : 'College event duty';
        } else {
          records[st.id] = 'A';
        }
      });

      sessions.push({
        id: `ses_${course.id}_${date}`,
        courseId: course.id,
        date,
        slot: course.defaultSlot,
        topic: topics[i % topics.length],
        records,
        notes,
        updatedAt: new Date(Date.now() - daysAgo * 86400000).toISOString(),
      });
    });
  });

  const courseEditorsByCourse = {
    c_dsa: [
      { id: 'cr_dsa_1', courseId: 'c_dsa', crName: 'Aarav Sharma', department: 'Computer Science & Engineering', semester: 'Sem 5', email: 'aarav.sharma@apex.edu', role: 'cr' },
    ],
    c_dbms: [
      { id: 'cr_dbms_1', courseId: 'c_dbms', crName: 'Maya Patel', department: 'Computer Science & Engineering', semester: 'Sem 5', email: 'maya.patel@apex.edu', role: 'cr' },
    ],
    c_prob: [
      { id: 'cr_prob_1', courseId: 'c_prob', crName: 'Priya Nair', department: 'Mathematics & Humanities', semester: 'Sem 3', email: 'priya.nair@apex.edu', role: 'cr' },
    ],
    c_oslab: [],
  };

  return {
    version: 1,
    isDemo: true,
    activeCourseId: courses[0].id,
    settings,
    courses,
    studentsByCourse,
    courseEditorsByCourse,
    sessions,
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const demo = buildDemoState();
      saveState(demo);
      return demo;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.courses) || !parsed.studentsByCourse || !Array.isArray(parsed.sessions)) {
      throw new Error('Corrupt state');
    }
    return parsed;
  } catch {
    const demo = buildDemoState();
    saveState(demo);
    return demo;
  }
}

function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Failed to save attendance state:', err);
  }
}

function buildEmptyState() {
  return {
    version: 1,
    isDemo: false,
    activeCourseId: null,
    settings: {
      institution: 'My College',
      department: 'Department',
      term: 'Fall 2026',
      instructor: 'Instructor',
      defaultThreshold: 75,
      lateWeight: 1,
      excusedPolicy: 'exclude',
      theme: 'light',
    },
    courses: [],
    studentsByCourse: {},
    sessions: [],
  };
}
