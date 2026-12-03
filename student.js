/**
 * student.js - Student Portal Logic, Anti-Cheat, and Test Execution
 */

// Application State
let currentUser = null;
let currentProfile = null;
let activeTests = [];
let userAttempts = {}; // { [test_id]: attempt_row }

// Live Test State
let currentTest = null;
let testQuestions = []; // Array of { id, text, marks, shuffledOptions: [{ text, originalIndex }] }
let currentQuestionIndex = 0;
let studentAnswers = {}; // { [question_id]: originalIndex }
let violationsCount = 0;
let maxAllowedViolations = 3;
let isTestActive = false;
let timerInterval = null;
let serverClockOffset = 0;
let testDeadlineMs = 0;
let lastViolationTimestamp = 0;
let progressSyncTimer = null;

/**
 * Persist student answers and violations progressively during test
 */
function persistProgress(testId, answers, violations) {
  if (!testId || !currentUser) return;
  try {
    localStorage.setItem('stutest_active_answers_' + testId, JSON.stringify(answers));
    localStorage.setItem('stutest_active_violations_' + testId, String(violations || 0));
    localStorage.setItem('stutest_active_test_id', testId);
  } catch (_) {}

  if (progressSyncTimer) clearTimeout(progressSyncTimer);
  progressSyncTimer = setTimeout(async () => {
    try {
      fetch(apiUrl('/api/save-progress'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testId, userId: currentUser.id, answers, violations })
      }).catch(() => {});
    } catch (_) {}
  }, 1000);
}

/**
 * Auto-submit exam immediately when tab is closed, refreshed, or left mid-test
 */
function handleAutoSubmitOnLeave() {
  if (!isTestActive || !currentTest || !currentUser) return;
  isTestActive = false;
  if (timerInterval) clearInterval(timerInterval);

  const payload = JSON.stringify({
    testId: currentTest.id,
    userId: currentUser.id,
    answers: studentAnswers,
    violations: violationsCount,
    auto: true
  });

  try {
    localStorage.setItem('stutest_abandoned_' + currentTest.id, 'true');
    localStorage.removeItem('stutest_active_test_id');
  } catch (_) {}

  // 1. sendBeacon to backend API (guaranteed delivery after tab closes)
  try {
    const blob = new Blob([payload], { type: 'application/json' });
    navigator.sendBeacon(apiUrl('/api/abandon-test'), blob);
  } catch (_) {}

  // 2. keepalive fetch to backend API
  try {
    fetch(apiUrl('/api/abandon-test'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true
    }).catch(() => {});
  } catch (_) {}

  // 3. direct Supabase RPC with keepalive
  try {
    const sb = getSupabase();
    if (sb && typeof SUPABASE_URL !== 'undefined') {
      sb.auth.getSession().then(({ data }) => {
        const token = (data && data.session && data.session.access_token) || SUPABASE_ANON_KEY;
        fetch(`${SUPABASE_URL}/rest/v1/rpc/submit_attempt`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + token,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            p_test_id: currentTest.id,
            p_answers: studentAnswers,
            p_violations: violationsCount,
            p_auto: true
          }),
          keepalive: true
        }).catch(() => {});
      }).catch(() => {});
    }
  } catch (_) {}
}

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', async () => {
  if (!isConfigured) {
    const banner = document.getElementById('config-warning-banner');
    if (banner) banner.style.display = 'block';
  }

  // Populate dynamic Class and Section dropdowns
  populateStudentDropdowns();

  setupEventListeners();
  await checkAuthSession();
});

/**
 * Populate dynamic class and section selectors for registration and profile prompt
 */
async function populateStudentDropdowns() {
  const signupClass = document.getElementById('signup-class');
  const promptClass = document.getElementById('prompt-class');
  const signupSection = document.getElementById('signup-section');
  const promptSection = document.getElementById('prompt-section');

  // 1. Instantly populate from local cache
  if (signupClass) populateClassSelect(signupClass, signupClass.value, { promptLabel: '-- Select Class --' });
  if (promptClass) populateClassSelect(promptClass, promptClass.value, { promptLabel: '-- Select Class --' });
  if (signupSection) populateSectionSelect(signupSection, signupSection.value, { promptLabel: '-- Select Section --' });
  if (promptSection) populateSectionSelect(promptSection, promptSection.value, { promptLabel: '-- Select Section --' });

  // 2. Fetch latest synced classes & sections from Supabase & backend
  try {
    await Promise.all([fetchGlobalClasses(), fetchGlobalSections()]);
    if (signupClass) populateClassSelect(signupClass, signupClass.value, { promptLabel: '-- Select Class --' });
    if (promptClass) populateClassSelect(promptClass, promptClass.value, { promptLabel: '-- Select Class --' });
    if (signupSection) populateSectionSelect(signupSection, signupSection.value, { promptLabel: '-- Select Section --' });
    if (promptSection) populateSectionSelect(promptSection, promptSection.value, { promptLabel: '-- Select Section --' });
  } catch (_) {}
}

/**
 * Setup static DOM event listeners
 */
function setupEventListeners() {
  // Prevent context menu (right click)
  document.addEventListener('contextmenu', (e) => {
    if (isTestActive) {
      e.preventDefault();
      return false;
    }
  });

  // Prevent copy, paste, cut, text selection
  document.addEventListener('copy', (e) => { if (isTestActive) e.preventDefault(); });
  document.addEventListener('paste', (e) => { if (isTestActive) e.preventDefault(); });
  document.addEventListener('cut', (e) => { if (isTestActive) e.preventDefault(); });
  document.addEventListener('selectstart', (e) => { if (isTestActive) e.preventDefault(); });

  // Prevent developer tool shortcuts & page inspection shortcuts
  document.addEventListener('keydown', (e) => {
    if (!isTestActive) return;

    // F12
    if (e.key === 'F12') {
      e.preventDefault();
      triggerViolation('F12 Developer Tools shortcut blocked');
      return false;
    }

    // Ctrl+Shift+I / J / C (DevTools)
    if (e.ctrlKey && e.shiftKey && ['I', 'i', 'J', 'j', 'C', 'c'].includes(e.key)) {
      e.preventDefault();
      triggerViolation('Inspect Element shortcut blocked');
      return false;
    }

    // Ctrl+U (View Source), Ctrl+S (Save), Ctrl+P (Print), Ctrl+C/V
    if (e.ctrlKey && ['u', 'U', 's', 'S', 'p', 'P'].includes(e.key)) {
      e.preventDefault();
      triggerViolation('Restricted keyboard shortcut blocked');
      return false;
    }
  });

  // Warn and immediately auto-submit if student closes tab, navigates away, or reloads
  window.addEventListener('beforeunload', (e) => {
    if (isTestActive && currentTest) {
      handleAutoSubmitOnLeave();
      e.preventDefault();
      e.returnValue = 'Your exam is currently in progress! Leaving this page will automatically submit your exam.';
      return e.returnValue;
    }
  });

  window.addEventListener('pagehide', () => {
    if (isTestActive && currentTest) {
      handleAutoSubmitOnLeave();
    }
  });

  // Visibility Change Listener (Tab switch / minimize)
  document.addEventListener('visibilitychange', () => {
    if (isTestActive && document.hidden) {
      triggerViolation('Tab switch or window minimization detected!');
    }
  });

  // Window Blur Listener (Clicking outside browser or switching application)
  window.addEventListener('blur', () => {
    if (isTestActive) {
      triggerViolation('Window lost focus or application switch detected!');
    }
  });

  // Fullscreen Change Listener
  document.addEventListener('fullscreenchange', () => {
    if (isTestActive && !document.fullscreenElement) {
      triggerViolation('Exited full screen mode!');
    }
  });
}

/**
 * Switch Auth Tabs between Login and Sign Up
 */
function switchAuthTab(tab) {
  const tabLogin = document.getElementById('tab-login');
  const tabSignup = document.getElementById('tab-signup');
  const formLogin = document.getElementById('form-login');
  const formSignup = document.getElementById('form-signup');

  if (tab === 'login') {
    tabLogin.classList.add('active');
    tabSignup.classList.remove('active');
    formLogin.style.display = 'block';
    formSignup.style.display = 'none';
  } else {
    tabSignup.classList.add('active');
    tabLogin.classList.remove('active');
    formSignup.style.display = 'block';
    formLogin.style.display = 'none';
  }
}

/**
 * Handle Student / User Login
 */
async function handleLogin(e) {
  e.preventDefault();
  const sb = getSupabase();
  if (!sb) return;

  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const btn = document.getElementById('btn-login-submit');

  btn.disabled = true;
  btn.textContent = 'Signing in...';

  try {
    let { data, error } = await sb.auth.signInWithPassword({ email, password });
    
    // Auto-fix if unconfirmed
    if (error && error.message && error.message.toLowerCase().includes('email not confirmed')) {
      try {
        await fetch(apiUrl('/api/auto-confirm'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email })
        });
        // Retry immediately
        const retry = await sb.auth.signInWithPassword({ email, password });
        data = retry.data;
        error = retry.error;
      } catch (e) {
        // ignore
      }
    }

    if (error) throw error;
    
    toast('Sign in successful! Welcome.', 'success');
    await checkAuthSession();
  } catch (err) {
    const msg = err.message || '';
    if (msg.toLowerCase().includes('invalid login credentials')) {
      toast('Invalid email or password. Please check your credentials.', 'error', 5000);
    } else {
      toast(msg || 'Sign in failed. Please try again.', 'error', 5000);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In';
  }
}

/**
 * Handle Student Sign Up (Single student name, class, section)
 */
async function handleSignup(e) {
  e.preventDefault();
  const sb = getSupabase();
  if (!sb) return;

  const fullName = document.getElementById('signup-name') ? document.getElementById('signup-name').value.trim() : '';
  const className = document.getElementById('signup-class') ? document.getElementById('signup-class').value.trim() : '';
  const section = document.getElementById('signup-section') ? document.getElementById('signup-section').value.trim() : '';
  const email = document.getElementById('signup-email').value.trim();
  const password = document.getElementById('signup-password').value;
  const btn = document.getElementById('btn-signup-submit');

  btn.disabled = true;
  btn.textContent = 'Creating account...';

  try {
    let directLoginNeeded = true;

    // 1. Try registration through backend endpoint (Node.js server)
    try {
      const regRes = await fetch(apiUrl('/api/register'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName, className, section, email, password })
      });

      const regType = regRes.headers.get('content-type') || '';
      if (!regRes.ok || regType.indexOf('application/json') === -1) {
        throw new Error('Backend API unavailable, switching to direct Supabase sign up');
      }
      const regData = await regRes.json();
      if (regData.error) throw new Error(regData.error);
    } catch (apiErr) {
      // 2. Fallback to direct client-side Supabase sign up (for Firebase Hosting / Static deployments)
      const { data: suData, error: suErr } = await sb.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: fullName,
            class_name: className,
            section: section
          }
        }
      });
      if (suErr) throw suErr;
      if (suData && suData.session) {
        directLoginNeeded = false;
      }
    }

    // 3. Immediate direct login
    if (directLoginNeeded) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }

    toast('Welcome, ' + (fullName || email) + '! Direct access granted.', 'success');
    await checkAuthSession();
  } catch (err) {
    console.error('Signup error:', err);
    toast(err.message || 'Account registration failed.', 'error', 6000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create Account';
  }
}

/**
 * Handle saving Class & Section prompt for existing accounts
 */
async function handleSaveClassSection(e) {
  e.preventDefault();
  if (!currentUser) return;
  const sb = getSupabase();

  const btn = document.getElementById('btn-save-class-section');
  const fullName = document.getElementById('prompt-name') ? document.getElementById('prompt-name').value.trim() : '';
  const className = document.getElementById('prompt-class') ? document.getElementById('prompt-class').value.trim() : '';
  const section = document.getElementById('prompt-section') ? document.getElementById('prompt-section').value.trim() : '';

  btn.disabled = true;
  btn.textContent = 'Saving details...';

  try {
    try {
      const res = await fetch(apiUrl('/api/update-profile'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: currentUser.id,
          fullName,
          className,
          section
        })
      });
      if (!res.ok) throw new Error('Profile API unavailable');
    } catch (_) {
      // Fallback directly to Supabase client
      if (sb) {
        const patch = {
          full_name: fullName,
          class_name: className,
          section: section
        };
        await sb.auth.updateUser({ data: patch });
        try {
          const { error: profErr } = await sb.from('profiles').update(patch).eq('id', currentUser.id);
          if (profErr && fullName) {
            await sb.from('profiles').update({ full_name: fullName }).eq('id', currentUser.id);
          }
        } catch (__) {}
      }
    }

    if (currentUser.user_metadata) {
      if (fullName) currentUser.user_metadata.full_name = fullName;
      currentUser.user_metadata.class_name = className;
      currentUser.user_metadata.section = section;
    }
    if (currentProfile) {
      if (fullName) currentProfile.full_name = fullName;
      currentProfile.class_name = className;
      currentProfile.section = section;
    }

    const modal = document.getElementById('class-section-modal');
    if (modal) modal.style.display = 'none';

    toast('Profile details updated successfully!', 'success');
    updateHeaderUI();
    showDashboard();
    await loadAvailableTests();
  } catch (err) {
    toast(err.message || 'Failed to save profile details', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save & Continue to Exams →';
  }
}

/**
 * Check authentication session on page load
 */
async function checkAuthSession() {
  const sb = getSupabase();
  if (!sb) return;

  try {
    const { data: { session }, error } = await sb.auth.getSession();
    if (error) throw error;

    if (session && session.user) {
      currentUser = session.user;
      currentProfile = await getProfile(currentUser.id);

      const userRole = (currentProfile && currentProfile.role) || 'student';
      const userClass = (currentProfile && currentProfile.class_name) || (currentUser.user_metadata && currentUser.user_metadata.class_name);
      const userSection = (currentProfile && currentProfile.section) || (currentUser.user_metadata && currentUser.user_metadata.section);

      // If student has not provided Class and Section yet, prompt them
      if (userRole === 'student' && (!userClass || !userSection)) {
        updateHeaderUI();
        document.getElementById('auth-section').style.display = 'none';
        document.getElementById('dashboard-section').style.display = 'none';

        // Pre-fill existing data in prompt modal
        const meta = currentUser.user_metadata || {};
        const nameInput = document.getElementById('prompt-name');
        const clsSelect = document.getElementById('prompt-class');
        const secSelect = document.getElementById('prompt-section');

        if (nameInput) nameInput.value = (currentProfile && currentProfile.full_name) || meta.full_name || meta.student1_name || currentUser.email.split('@')[0];
        if (clsSelect) populateClassSelect(clsSelect, userClass || '', { promptLabel: '-- Select Class --' });
        if (secSelect) populateSectionSelect(secSelect, userSection || '', { promptLabel: '-- Select Section --' });

        const modal = document.getElementById('class-section-modal');
        if (modal) modal.style.display = 'flex';
        return;
      }

      const modal = document.getElementById('class-section-modal');
      if (modal) modal.style.display = 'none';

      updateHeaderUI();
      showDashboard();
      await loadAvailableTests();
    } else {
      currentUser = null;
      currentProfile = null;
      showAuthUI();
    }
  } catch (err) {
    console.error('Session check error:', err);
    showAuthUI();
  }
}

/**
 * Update Navbar with profile details
 */
function updateHeaderUI() {
  const headerStatus = document.getElementById('user-status-area');
  const nameEl = document.getElementById('header-user-name');
  const badgeEl = document.getElementById('header-role-badge');
  const adminBtn = document.getElementById('btn-admin-portal');

  if (currentUser) {
    headerStatus.style.display = 'flex';
    const displayName = (currentProfile && currentProfile.full_name) || (currentUser.user_metadata && currentUser.user_metadata.full_name) || currentUser.email.split('@')[0];
    const role = (currentProfile && currentProfile.role) || 'student';
    const userClass = (currentProfile && currentProfile.class_name) || (currentUser.user_metadata && currentUser.user_metadata.class_name);
    const userSection = (currentProfile && currentProfile.section) || (currentUser.user_metadata && currentUser.user_metadata.section);

    if (role === 'student' && userClass) {
      const secTag = userSection ? ` - Sec ${userSection}` : '';
      nameEl.textContent = `${displayName} (${userClass}${secTag})`;
    } else {
      nameEl.textContent = displayName;
    }
    
    badgeEl.textContent = role === 'admin' ? 'Teacher / Admin' : 'Student';
    badgeEl.className = role === 'admin' ? 'badge badge-warning' : 'badge badge-info';

    if (role === 'admin') {
      adminBtn.style.display = 'inline-flex';
    } else {
      adminBtn.style.display = 'none';
    }
  } else {
    headerStatus.style.display = 'none';
  }
}

function showAuthUI() {
  document.getElementById('auth-section').style.display = 'flex';
  document.getElementById('dashboard-section').style.display = 'none';
  document.getElementById('test-layout-screen').style.display = 'none';
  document.getElementById('result-section').style.display = 'none';
  document.getElementById('main-header').style.display = 'flex';
}

function showDashboard() {
  document.getElementById('auth-section').style.display = 'none';
  document.getElementById('dashboard-section').style.display = 'block';
  document.getElementById('test-layout-screen').style.display = 'none';
  document.getElementById('result-section').style.display = 'none';
  document.getElementById('main-header').style.display = 'flex';
}

/**
 * Load Active Tests & Student's past attempts
 */
async function loadAvailableTests() {
  const sb = getSupabase();
  if (!sb) return;

  const loadingEl = document.getElementById('tests-loading');
  const noTestsEl = document.getElementById('no-tests');
  const gridEl = document.getElementById('tests-list');

  loadingEl.style.display = 'block';
  noTestsEl.style.display = 'none';
  gridEl.innerHTML = '';

  try {
    // 1. Fetch tests (RLS automatically filters is_active or admin)
    let tests = [];
    try {
      const { data, error } = await sb
        .from('tests')
        .select('id, title, target_class, duration_minutes, max_violations, is_active, show_score, created_at')
        .order('created_at', { ascending: false });
      if (error) throw error;
      tests = data || [];
    } catch (e) {
      // Fallback if target_class column not added yet
      const { data, error } = await sb
        .from('tests')
        .select('id, title, duration_minutes, max_violations, is_active, show_score, created_at')
        .order('created_at', { ascending: false });
      if (error) throw error;
      tests = data || [];
    }

    // 2. Filter tests for the logged-in student's Class
    const userRole = (currentProfile && currentProfile.role) || 'student';
    const userClass = (currentProfile && currentProfile.class_name) || (currentUser && currentUser.user_metadata && currentUser.user_metadata.class_name) || '';

    activeTests = (tests || []).filter(test => {
      if (userRole === 'admin') return true; // Teachers see all tests

      const target = test.target_class || 'ALL';
      if (target === 'ALL') return true; // Open to all classes

      return isClassMatch(userClass, target);
    });

    // 3. Fetch student's own attempts
    const { data: attempts, error: attErr } = await sb
      .from('attempts')
      .select('id, test_id, started_at, submitted_at, score, total, violations, auto_submitted, answers');

    if (!attErr && attempts) {
      userAttempts = {};
      for (const a of attempts) {
        // If an attempt exists but was not finalized (e.g. browser was closed mid-test):
        if (!a.submitted_at) {
          let localAnswers = {};
          try {
            const raw = localStorage.getItem('stutest_active_answers_' + a.test_id);
            if (raw) localAnswers = JSON.parse(raw);
          } catch (_) {}
          const finalAnswers = (a.answers && Object.keys(a.answers).length > 0) ? a.answers : localAnswers;
          const finalViolations = a.violations || 0;

          // Auto-finalize attempt immediately so student cannot restart
          try {
            const { data: subRes, error: subErr } = await sb.rpc('submit_attempt', {
              p_test_id: a.test_id,
              p_answers: finalAnswers,
              p_violations: finalViolations,
              p_auto: true
            });
            if (!subErr && subRes) {
              a.score = subRes.score;
              a.total = subRes.total;
            }
            a.submitted_at = new Date().toISOString();
            a.auto_submitted = true;
          } catch (_) {
            try {
              const res = await fetch(apiUrl('/api/abandon-test'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  testId: a.test_id,
                  userId: currentUser.id,
                  answers: finalAnswers,
                  violations: finalViolations,
                  auto: true
                })
              });
              if (res.ok) {
                const json = await res.json();
                if (json.score !== undefined) a.score = json.score;
                if (json.total !== undefined) a.total = json.total;
              }
              a.submitted_at = new Date().toISOString();
              a.auto_submitted = true;
            } catch (__) {}
          }
        }
        userAttempts[a.test_id] = a;
      }
    }

    loadingEl.style.display = 'none';

    if (activeTests.length === 0) {
      noTestsEl.style.display = 'block';
      return;
    }

    renderTestsGrid();
  } catch (err) {
    loadingEl.style.display = 'none';
    if (err.message && err.message.includes('public.tests')) {
      toast('Database tables missing! Please run the SQL migration in Supabase SQL Editor.', 'error', 8000);
    } else {
      toast('Failed to load tests: ' + err.message, 'error');
    }
  }
}

/**
 * Render Active Tests Grid
 */
function renderTestsGrid() {
  const gridEl = document.getElementById('tests-list');
  gridEl.innerHTML = '';

  activeTests.forEach(test => {
    const attempt = userAttempts[test.id];

    const card = document.createElement('div');
    card.className = 'test-card';

    let actionBtnHtml = '';
    let statusBadgeHtml = '';

    // If an attempt exists, the student has already taken or abandoned this exam -> LOCKED!
    if (attempt) {
      const isAuto = attempt.auto_submitted || !attempt.submitted_at;
      statusBadgeHtml = isAuto
        ? `<span class="badge badge-danger">⚠️ Auto-Submitted</span>`
        : `<span class="badge badge-success">✓ Completed</span>`;

      let scoreHtml = '';
      if (test.show_score && attempt.score !== null && attempt.score !== undefined) {
        scoreHtml = `<strong>Score: ${attempt.score} / ${attempt.total}</strong>`;
      } else {
        scoreHtml = `<span>Result recorded</span>`;
      }

      actionBtnHtml = `
        <div style="display: flex; align-items: center; justify-content: space-between; margin-top: 1rem; flex-wrap: wrap; gap: 0.5rem;">
          <span style="font-size: 0.9rem; color: var(--text-muted);">${scoreHtml}</span>
          <div style="display: flex; gap: 0.4rem;">
            <button class="btn btn-secondary btn-sm" onclick="openReviewForTest('${test.id}')">View Solutions 🔍</button>
            <button class="btn btn-secondary btn-sm" disabled title="You have already taken or abandoned this examination">Submitted</button>
          </div>
        </div>
      `;
    } else {
      statusBadgeHtml = `<span class="badge badge-info">Active</span>`;
      actionBtnHtml = `
        <div style="margin-top: 1rem; text-align: right;">
          <button class="btn btn-primary" onclick="openInstructions('${test.id}')">Start Exam →</button>
        </div>
      `;
    }

    const classBadge = test.target_class && test.target_class !== 'ALL'
      ? `<span class="badge badge-info" style="font-weight: 700;">${escapeHtml(formatClassName(test.target_class))}</span>`
      : `<span class="badge badge-secondary">All Classes</span>`;

    card.innerHTML = `
      <div>
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem; flex-wrap: wrap;">
          <h3 style="font-size: 1.15rem; font-weight: 700; margin: 0;">${escapeHtml(test.title)}</h3>
          <div style="display: flex; align-items: center; gap: 0.4rem;">
            ${classBadge}
            ${statusBadgeHtml}
          </div>
        </div>
        <div class="test-meta" style="margin-top: 0.5rem;">
          <span>⏱️ ${test.duration_minutes} Minutes</span>
          <span>•</span>
          <span>⚠️ Max Violations: ${test.max_violations}</span>
        </div>
      </div>
      ${actionBtnHtml}
    `;

    gridEl.appendChild(card);
  });
}

/**
 * Open Instructions Modal before starting test
 */
function openInstructions(testId) {
  if (userAttempts[testId]) {
    toast('You have already started or submitted this examination. Retakes are not allowed without teacher permission.', 'error', 6000);
    return;
  }

  const test = activeTests.find(t => t.id === testId);
  if (!test) return;

  currentTest = test;
  document.getElementById('inst-test-title').textContent = test.title;
  document.getElementById('inst-duration').textContent = test.duration_minutes;
  document.getElementById('inst-violations').textContent = test.max_violations;
  document.getElementById('instructions-modal').style.display = 'flex';
}

function closeInstructions() {
  document.getElementById('instructions-modal').style.display = 'none';
  currentTest = null;
}

/**
 * Start Test in Fullscreen Mode (User Gesture Required)
 */
async function startFullscreenTest() {
  if (!currentTest || userAttempts[currentTest.id]) {
    toast('You have already started or submitted this examination.', 'error', 6000);
    closeInstructions();
    return;
  }

  const startBtn = document.getElementById('btn-start-fullscreen');
  startBtn.disabled = true;
  startBtn.textContent = 'Initializing Full Screen...';

  try {
    // 1. Request Fullscreen
    const docEl = document.documentElement;
    if (docEl.requestFullscreen) {
      await docEl.requestFullscreen();
    } else if (docEl.webkitRequestFullscreen) {
      await docEl.webkitRequestFullscreen();
    } else if (docEl.msRequestFullscreen) {
      await docEl.msRequestFullscreen();
    }
  } catch (err) {
    startBtn.disabled = false;
    startBtn.textContent = 'Start Exam in Full Screen 🚀';
    toast('Full screen permission denied. Please allow full screen to proceed with the exam.', 'error', 5000);
    return;
  }

  // 2. Hide instructions modal & header
  document.getElementById('instructions-modal').style.display = 'none';
  document.getElementById('main-header').style.display = 'none';
  document.getElementById('dashboard-section').style.display = 'none';

  // 3. Call start_attempt RPC & get_questions RPC
  const sb = getSupabase();
  try {
    toast('Connecting to exam server...', 'info', 2000);

    const { data: attemptInfo, error: startErr } = await sb.rpc('start_attempt', {
      p_test_id: currentTest.id
    });

    if (startErr) throw startErr;

    const { data: questions, error: qErr } = await sb.rpc('get_questions', {
      p_test_id: currentTest.id
    });

    if (qErr) throw qErr;

    if (!questions || questions.length === 0) {
      throw new Error('This exam currently has no questions. Please contact your instructor.');
    }

    // Initialize test session
    initTestSession(attemptInfo, questions);
  } catch (err) {
    console.error('Test start error:', err);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    showDashboard();
    handleRpcError(err);
  } finally {
    startBtn.disabled = false;
    startBtn.textContent = 'Start Exam in Full Screen 🚀';
  }
}

/**
 * Initialize test session after RPC responses
 */
function initTestSession(attemptInfo, questions) {
  isTestActive = true;
  studentAnswers = {};
  violationsCount = 0;
  maxAllowedViolations = attemptInfo.max_violations !== undefined ? attemptInfo.max_violations : currentTest.max_violations;

  // Compute server clock offset
  const serverNowMs = new Date(attemptInfo.server_now).getTime();
  const localNowMs = Date.now();
  serverClockOffset = serverNowMs - localNowMs;
  testDeadlineMs = new Date(attemptInfo.deadline).getTime();

  // Shuffle questions array
  const shuffledQList = shuffleArray([...questions]);

  // Shuffle options for each question, preserving originalIndex (0..3)
  testQuestions = shuffledQList.map(q => {
    const rawOptions = Array.isArray(q.options) ? q.options : JSON.parse(q.options);
    const optionsWithIndices = rawOptions.map((text, idx) => ({ text, originalIndex: idx }));
    const shuffledOptions = shuffleArray(optionsWithIndices);
    return {
      id: q.id,
      text: q.text,
      marks: q.marks || 1,
      shuffledOptions
    };
  });

  currentQuestionIndex = 0;

  // Update UI Elements
  document.getElementById('live-test-title').textContent = attemptInfo.title || currentTest.title;
  const setBadge = document.getElementById('live-set-badge');
  if (setBadge) {
    setBadge.textContent = attemptInfo.assigned_set ? 'Set ' + attemptInfo.assigned_set : 'Set A';
  }
  document.getElementById('live-violation-max').textContent = maxAllowedViolations;
  document.getElementById('overlay-violation-max').textContent = maxAllowedViolations;
  updateViolationBadge();

  // Show test screen
  document.getElementById('test-layout-screen').style.display = 'flex';

  // Render question palette & first question
  renderQuestionPalette();
  renderCurrentQuestion();

  // Start Server-Synced Countdown Timer
  startTimer();
}

/**
 * Fisher-Yates array shuffle helper
 */
function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Server-Synced Countdown Timer
 */
function startTimer() {
  if (timerInterval) clearInterval(timerInterval);

  const updateClock = () => {
    if (!isTestActive) return;

    const currentServerTimeMs = Date.now() + serverClockOffset;
    const remainingMs = testDeadlineMs - currentServerTimeMs;
    const remainingSecs = Math.max(0, Math.floor(remainingMs / 1000));

    const timerBox = document.getElementById('test-timer-box');
    const timerText = document.getElementById('test-time-remaining');
    timerText.textContent = formatTimeRemaining(remainingSecs);

    // Warning if less than 2 minutes (120 seconds)
    if (remainingSecs <= 120) {
      timerBox.classList.add('timer-warning');
    } else {
      timerBox.classList.remove('timer-warning');
    }

    // Time expired -> Auto submit
    if (remainingSecs <= 0) {
      clearInterval(timerInterval);
      toast('Time expired! Your exam is being automatically submitted...', 'warning', 4000);
      submitTest(true);
    }
  };

  updateClock();
  timerInterval = setInterval(updateClock, 1000);
}

/**
 * Render Current Question View
 */
function renderCurrentQuestion() {
  if (!testQuestions || testQuestions.length === 0) return;

  const q = testQuestions[currentQuestionIndex];
  const total = testQuestions.length;

  document.getElementById('display-q-number').textContent = `Question ${currentQuestionIndex + 1} of ${total}`;
  document.getElementById('display-q-marks').textContent = `Marks: ${q.marks}`;
  document.getElementById('display-q-text').textContent = q.text;

  const optionsContainer = document.getElementById('display-options-container');
  optionsContainer.innerHTML = '';

  const letters = ['A', 'B', 'C', 'D'];
  const chosenOriginalIndex = studentAnswers[q.id];

  q.shuffledOptions.forEach((opt, optIdx) => {
    const isSelected = chosenOriginalIndex !== undefined && chosenOriginalIndex === opt.originalIndex;
    const item = document.createElement('div');
    item.className = `option-item ${isSelected ? 'selected' : ''}`;
    item.onclick = () => selectOption(q.id, opt.originalIndex);

    item.innerHTML = `
      <input type="radio" class="option-radio" name="question_option" ${isSelected ? 'checked' : ''} onclick="event.stopPropagation(); selectOption('${q.id}', ${opt.originalIndex})">
      <span class="option-letter">${letters[optIdx]}</span>
      <span class="option-text">${escapeHtml(opt.text)}</span>
    `;

    optionsContainer.appendChild(item);
  });

  const nextBtn = document.getElementById('btn-next-q');
  if (currentQuestionIndex === total - 1) {
    nextBtn.textContent = 'Review & Submit →';
    nextBtn.onclick = showSubmitConfirm;
  } else {
    nextBtn.textContent = 'Next →';
    nextBtn.onclick = () => navigateQuestion(1);
  }

  updateQuestionPalette();
}

/**
 * Handle Option Selection
 */
function selectOption(questionId, originalIndex) {
  if (!isTestActive) return;
  studentAnswers[questionId] = originalIndex;
  renderCurrentQuestion();
  updateAttemptedCount();
  if (currentTest) persistProgress(currentTest.id, studentAnswers, violationsCount);
}

/**
 * Clear selection for current question
 */
function clearCurrentSelection() {
  if (!isTestActive) return;
  const q = testQuestions[currentQuestionIndex];
  delete studentAnswers[q.id];
  renderCurrentQuestion();
  updateAttemptedCount();
  if (currentTest) persistProgress(currentTest.id, studentAnswers, violationsCount);
}

/**
 * Navigate to Prev / Next question
 */
function navigateQuestion(delta) {
  if (delta < 1) return;
  const newIndex = currentQuestionIndex + delta;
  if (newIndex < testQuestions.length) {
    currentQuestionIndex = newIndex;
    renderCurrentQuestion();
  }
}

/**
 * Jump to a specific question via Palette
 */
function jumpToQuestion(index) {
  if (index !== currentQuestionIndex + 1) return;
  if (index < testQuestions.length) {
    currentQuestionIndex = index;
    renderCurrentQuestion();
  }
}

/**
 * Build Question Palette Grid
 */
function renderQuestionPalette() {
  const grid = document.getElementById('palette-grid');
  grid.innerHTML = '';

  testQuestions.forEach((q, idx) => {
    const btn = document.createElement('button');
    btn.className = 'palette-btn';
    btn.id = `palette-btn-${idx}`;
    btn.textContent = idx + 1;
    btn.type = 'button';
    btn.disabled = true;
    btn.title = 'Questions open only in order. You cannot go back.';
    grid.appendChild(btn);
  });

  updateQuestionPalette();
  updateAttemptedCount();
}

/**
 * Update palette buttons classes (answered, current)
 */
function updateQuestionPalette() {
  testQuestions.forEach((q, idx) => {
    const btn = document.getElementById(`palette-btn-${idx}`);
    if (!btn) return;

    const isAnswered = studentAnswers[q.id] !== undefined;
    const isCurrent = idx === currentQuestionIndex;

    btn.className = 'palette-btn';
    if (isAnswered) btn.classList.add('answered');
    if (isCurrent) btn.classList.add('current');
  });
}

/**
 * Update attempted count display
 */
function updateAttemptedCount() {
  const answered = Object.keys(studentAnswers).length;
  const total = testQuestions.length;
  const countText = `${answered} / ${total}`;
  
  const el = document.getElementById('attempted-count-text');
  if (el) el.textContent = countText;

  const confAnswered = document.getElementById('confirm-answered-count');
  const confTotal = document.getElementById('confirm-total-count');
  if (confAnswered) confAnswered.textContent = answered;
  if (confTotal) confTotal.textContent = total;
}

/**
 * Trigger Anti-Cheat Security Violation
 * Debounced by 1.5 seconds so one window switch doesn't register multiple times
 */
function triggerViolation(reason) {
  if (!isTestActive) return;

  const now = Date.now();
  if (now - lastViolationTimestamp < 1500) {
    return; // Ignore duplicate immediate events
  }
  lastViolationTimestamp = now;

  violationsCount++;
  updateViolationBadge();
  if (currentTest) persistProgress(currentTest.id, studentAnswers, violationsCount);

  console.warn(`Anti-cheat violation #${violationsCount}: ${reason}`);

  // Check if max violations exceeded
  if (violationsCount > maxAllowedViolations) {
    document.getElementById('violation-overlay').style.display = 'none';
    toast(`Maximum violations (${maxAllowedViolations}) exceeded! The exam is being auto-submitted.`, 'error', 6000);
    submitTest(true);
    return;
  }

  // Show warning overlay
  document.getElementById('overlay-violation-count').textContent = violationsCount;
  document.getElementById('overlay-violation-max').textContent = maxAllowedViolations;
  document.getElementById('overlay-violation-desc').innerHTML = `
    <strong>Warning:</strong> ${escapeHtml(reason)}<br>
    Navigating away from the exam tab is strictly prohibited. This is violation #${violationsCount}.<br>
    Exceeding ${maxAllowedViolations} violations will trigger an immediate <strong>auto-submission</strong>.
  `;
  document.getElementById('violation-overlay').style.display = 'flex';
}

/**
 * Update violation badge in topbar
 */
function updateViolationBadge() {
  const countEl = document.getElementById('live-violation-count');
  const badgeEl = document.getElementById('live-violation-badge');
  if (countEl) countEl.textContent = violationsCount;

  if (badgeEl) {
    if (violationsCount > 0) {
      badgeEl.classList.add('violation-danger');
    } else {
      badgeEl.classList.remove('violation-danger');
    }
  }
}

/**
 * Dismiss Violation Warning & Re-Enter Fullscreen
 */
async function dismissViolationWarning() {
  try {
    const docEl = document.documentElement;
    if (!document.fullscreenElement) {
      if (docEl.requestFullscreen) await docEl.requestFullscreen();
      else if (docEl.webkitRequestFullscreen) await docEl.webkitRequestFullscreen();
    }
  } catch (e) {
    console.error('Fullscreen re-request failed:', e);
  }
  document.getElementById('violation-overlay').style.display = 'none';
}

/**
 * Show submit confirmation modal
 */
function showSubmitConfirm() {
  if (!isTestActive) return;
  updateAttemptedCount();
  document.getElementById('submit-confirm-modal').style.display = 'flex';
}

function hideSubmitConfirm() {
  document.getElementById('submit-confirm-modal').style.display = 'none';
}

/**
 * Submit Test via Server-Side RPC
 */
async function submitTest(isAuto = false) {
  if (!isTestActive && !isAuto) return;

  hideSubmitConfirm();
  isTestActive = false; // Stop tracking violations during submission
  if (timerInterval) clearInterval(timerInterval);

  const finalSubmitBtn = document.getElementById('btn-final-submit');
  if (finalSubmitBtn) {
    finalSubmitBtn.disabled = true;
    finalSubmitBtn.textContent = 'Submitting...';
  }

  // Exit Fullscreen cleanly
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    }
  } catch (e) {
    // Ignore fullscreen exit errors
  }

  const sb = getSupabase();
  try {
    const { data: result, error: submitErr } = await sb.rpc('submit_attempt', {
      p_test_id: currentTest.id,
      p_answers: studentAnswers,
      p_violations: violationsCount,
      p_auto: isAuto
    });

    if (submitErr) throw submitErr;

    // Display Result Screen
    showResultScreen(result, isAuto);
  } catch (err) {
    console.error('Submit attempt failed:', err);
    // Don't lose answers: allow retry
    isTestActive = true; // allow retrying
    toast('Error submitting exam: ' + (err.message || 'Network error') + '. Please try again.', 'error', 7000);
    showSubmitConfirm();
  } finally {
    if (finalSubmitBtn) {
      finalSubmitBtn.disabled = false;
      finalSubmitBtn.textContent = 'Confirm Submit';
    }
  }
}

/**
 * Show Result Screen
 */
function showResultScreen(result, isAuto) {
  isTestActive = false;
  document.getElementById('test-layout-screen').style.display = 'none';
  document.getElementById('violation-overlay').style.display = 'none';
  document.getElementById('main-header').style.display = 'flex';

  const resultSec = document.getElementById('result-section');
  const statusMsg = document.getElementById('result-status-msg');
  const scoreBox = document.getElementById('result-score-box');
  const scoreDisplay = document.getElementById('result-score-display');
  const pendingBox = document.getElementById('result-pending-box');

  resultSec.style.display = 'block';

  if (isAuto) {
    statusMsg.textContent = 'Your examination was automatically submitted due to time expiration or exceeding security violations.';
  } else {
    statusMsg.textContent = 'Your examination attempt has been securely received.';
  }

  // If score is returned by server (show_score was true)
  if (result && result.score !== undefined && result.score !== null) {
    scoreBox.style.display = 'block';
    pendingBox.style.display = 'none';
    scoreDisplay.textContent = `${result.score} / ${result.total}`;

    // Render detailed solution breakdown
    const reviewContainer = document.getElementById('result-review-container');
    const reviewStats = document.getElementById('result-review-stats');
    const reviewList = document.getElementById('result-review-list');

    if (result.review && Array.isArray(result.review)) {
      reviewContainer.style.display = 'block';
      renderReviewCards(result.review, reviewStats, reviewList);
    } else {
      // Fetch via get_attempt_review RPC
      sb.rpc('get_attempt_review', { p_test_id: currentTest.id }).then(({ data, error }) => {
        if (!error && data && data.review && Array.isArray(data.review)) {
          reviewContainer.style.display = 'block';
          renderReviewCards(data.review, reviewStats, reviewList);
        }
      }).catch(() => {});
    }
  } else {
    scoreBox.style.display = 'none';
    pendingBox.style.display = 'block';
    const reviewContainer = document.getElementById('result-review-container');
    if (reviewContainer) reviewContainer.style.display = 'none';
  }
}

/**
 * Render Review Cards & Analytics
 */
function renderReviewCards(reviewItems, statsContainer, listContainer) {
  if (!reviewItems || !statsContainer || !listContainer) return;

  statsContainer.innerHTML = '';
  listContainer.innerHTML = '';

  let correctCount = 0;
  let incorrectCount = 0;
  let skippedCount = 0;
  let totalScore = 0;
  let totalMaxMarks = 0;

  reviewItems.forEach(item => {
    totalMaxMarks += item.marks || 1;
    if (item.selected_index === null || item.selected_index === undefined) {
      skippedCount++;
    } else if (item.is_correct) {
      correctCount++;
      totalScore += item.marks || 1;
    } else {
      incorrectCount++;
    }
  });

  const accuracyPct = reviewItems.length > 0 ? Math.round((correctCount / reviewItems.length) * 100) : 0;

  // Render Stats Grid
  statsContainer.innerHTML = `
    <div class="review-stat-card">
      <div class="review-stat-num" style="color: var(--primary);">${reviewItems.length}</div>
      <div class="review-stat-label">Total Questions</div>
    </div>
    <div class="review-stat-card">
      <div class="review-stat-num" style="color: var(--success);">${correctCount}</div>
      <div class="review-stat-label">Correct ✓</div>
    </div>
    <div class="review-stat-card">
      <div class="review-stat-num" style="color: var(--danger);">${incorrectCount}</div>
      <div class="review-stat-label">Incorrect ✕</div>
    </div>
    <div class="review-stat-card">
      <div class="review-stat-num" style="color: var(--warning);">${skippedCount}</div>
      <div class="review-stat-label">Unanswered</div>
    </div>
    <div class="review-stat-card">
      <div class="review-stat-num" style="color: var(--primary);">${accuracyPct}%</div>
      <div class="review-stat-label">Accuracy</div>
    </div>
  `;

  // Render Question Review Cards
  const letters = ['A', 'B', 'C', 'D'];

  reviewItems.forEach((item, idx) => {
    const rawOptions = Array.isArray(item.options) ? item.options : JSON.parse(item.options || '[]');
    const isSkipped = item.selected_index === null || item.selected_index === undefined;
    const isCorrect = item.is_correct;

    let cardStatusClass = 'review-skipped';
    let statusBadge = '<span class="badge badge-warning">Unanswered (0 Marks)</span>';

    if (!isSkipped) {
      if (isCorrect) {
        cardStatusClass = 'review-correct';
        statusBadge = `<span class="badge badge-success">✓ Correct (+${item.marks} Marks)</span>`;
      } else {
        cardStatusClass = 'review-incorrect';
        statusBadge = '<span class="badge badge-danger">✕ Incorrect (0 Marks)</span>';
      }
    }

    const card = document.createElement('div');
    card.className = `review-card ${cardStatusClass}`;

    let optionsHtml = '';
    rawOptions.forEach((optText, optIdx) => {
      let optionClass = 'review-option';
      let tagHtml = '';

      const isCorrectOpt = optIdx === item.correct_index;
      const isSelectedOpt = optIdx === item.selected_index;

      if (isCorrectOpt) {
        optionClass += ' opt-correct';
        tagHtml = '<span class="review-pill review-pill-correct">✓ Correct Answer</span>';
      } else if (isSelectedOpt && !isCorrect) {
        optionClass += ' opt-wrong-selected';
        tagHtml = '<span class="review-pill review-pill-wrong">✕ Your Answer</span>';
      }

      optionsHtml += `
        <div class="${optionClass}">
          <div style="display: flex; align-items: center; gap: 0.65rem;">
            <strong style="width: 22px;">${letters[optIdx]}.</strong>
            <span>${escapeHtml(optText)}</span>
          </div>
          ${tagHtml}
        </div>
      `;
    });

    card.innerHTML = `
      <div class="review-header">
        <span style="font-weight: 700; color: var(--text-muted); font-size: 0.9rem;">Question ${idx + 1}</span>
        ${statusBadge}
      </div>
      <div class="review-q-title">${escapeHtml(item.question_text)}</div>
      <div class="review-options-list">
        ${optionsHtml}
      </div>
    `;

    listContainer.appendChild(card);
  });
}

/**
 * Open Review Modal for previously submitted test from Dashboard
 */
async function openReviewForTest(testId) {
  const sb = getSupabase();
  if (!sb) return;

  const test = activeTests.find(t => t.id === testId);
  const modalTitle = document.getElementById('modal-review-title');
  const modalStats = document.getElementById('modal-review-stats');
  const modalList = document.getElementById('modal-review-list');
  const modal = document.getElementById('review-modal');

  if (modalTitle) modalTitle.textContent = (test ? test.title : 'Examination') + ' - Solutions';
  modalStats.innerHTML = '';
  modalList.innerHTML = '<div style="text-align: center; padding: 2rem; color: var(--text-muted);">Loading solution review...</div>';
  modal.style.display = 'flex';

  try {
    const { data, error } = await sb.rpc('get_attempt_review', { p_test_id: testId });
    if (error) throw error;

    if (!data || !data.review || data.review.length === 0) {
      modalList.innerHTML = '<div style="text-align: center; padding: 2rem; color: var(--text-muted);">No question review data available for this attempt.</div>';
      return;
    }

    renderReviewCards(data.review, modalStats, modalList);
  } catch (err) {
    modalList.innerHTML = `<div style="text-align: center; padding: 2rem; color: var(--danger);">Failed to load review: ${escapeHtml(err.message)}</div>`;
  }
}

function closeReviewModal() {
  document.getElementById('review-modal').style.display = 'none';
}

/**
 * Return to Student Dashboard
 */
function backToDashboard() {
  document.getElementById('result-section').style.display = 'none';
  showDashboard();
  loadAvailableTests();
}

/**
 * User-friendly RPC error handler
 */
function handleRpcError(err) {
  const msg = err.message || '';
  if (msg.includes('already_submitted')) {
    toast('You have already submitted an attempt for this examination.', 'warning', 4500);
  } else if (msg.includes('test_not_available')) {
    toast('This examination is currently inactive or unavailable.', 'error', 4500);
  } else if (msg.includes('no_active_attempt')) {
    toast('No active exam session was found. Please refresh and try again.', 'error', 4500);
  } else {
    toast(msg || 'An error occurred. Please try again.', 'error', 4500);
  }
}
