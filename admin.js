/**
 * admin.js - Teacher Dashboard Logic & Management
 */

// Application State
let adminUser = null;
let adminProfile = null;
let allTests = [];
let selectedTestId = null;
let selectedSetFilter = 'ALL';
let selectedTestClassFilter = 'ALL';
let lastCountsMap = {};
let currentQuestions = [];
let currentResults = [];
let parsedCsvQuestions = [];

// Results Filter State
let resultSearchQuery = '';
let resultClassFilter = 'ALL';
let resultSchoolFilter = 'ALL';
let resultSortType = 'winner';

// Paper Review Modal State
let currentPaperZoom = 'normal';
let isPaperFullscreen = false;

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', async () => {
  if (!isConfigured) {
    const banner = document.getElementById('admin-config-banner');
    if (banner) banner.style.display = 'block';
  }

  await verifyAdminAccess();
});

/**
 * Route Guard: Verify Admin Access
 */
async function verifyAdminAccess() {
  const sb = getSupabase();
  if (!sb) return;

  const { data: { session } } = await sb.auth.getSession();
  if (!session || !session.user) {
    toast('Access denied. Please sign in first.', 'warning');
    setTimeout(() => { window.location.href = 'index.html'; }, 1000);
    return;
  }

  adminUser = session.user;
  adminProfile = await getProfile(adminUser.id);

  if (!adminProfile || adminProfile.role !== 'admin') {
    toast('Your account does not have Admin / Teacher permissions.', 'error', 4000);
    setTimeout(() => { window.location.href = 'index.html'; }, 1500);
    return;
  }

  // Update header name
  const nameEl = document.getElementById('admin-user-name');
  if (nameEl) {
    nameEl.textContent = adminProfile.full_name || adminUser.email;
  }

  // Load classes & populate dropdowns
  await refreshAdminClassDropdowns();
  await refreshAdminSchoolDropdowns();

  // Load initial tests list
  await loadAllTests();
}

/**
 * ========================================================
 * DYNAMIC CLASS MANAGEMENT FOR TEACHER DASHBOARD
 * ========================================================
 */

/**
 * Refresh all Class dropdowns across admin panels
 */
async function refreshAdminClassDropdowns() {
  const classes = await fetchGlobalClasses();

  // 1. Filter dropdown in Tab 1 (Tests Management)
  const filterEl = document.getElementById('filter-test-class');
  if (filterEl) {
    populateClassSelect(filterEl, selectedTestClassFilter, { includeAll: true, allLabel: 'All Classes' });
  }

  // 2. Target class in Create/Edit Test Modal
  const modalSelect = document.getElementById('test-class-select');
  if (modalSelect) {
    populateClassSelect(modalSelect, modalSelect.value || 'ALL', { includeAll: true, allLabel: 'All Classes (Common)' });
  }

  // 3. Class filter in Results Tab 3
  const resSelect = document.getElementById('result-class-filter');
  if (resSelect) {
    populateClassSelect(resSelect, resultClassFilter, { includeAll: true, allLabel: 'All Classes' });
  }

  // 4. Update chips if modal is currently open
  renderClassesChips(classes);
}

/**
 * Open Manage Classes Modal
 */
function openAddClassModal() {
  const modal = document.getElementById('add-class-modal');
  if (!modal) return;
  modal.style.display = 'flex';
  const input = document.getElementById('new-class-input');
  if (input) {
    input.value = '';
    setTimeout(() => input.focus(), 100);
  }
  renderClassesChips();
}

/**
 * Close Manage Classes Modal
 */
function closeAddClassModal() {
  const modal = document.getElementById('add-class-modal');
  if (modal) modal.style.display = 'none';
}

/**
 * Render chips of currently available classes with delete button for any class
 */
function renderClassesChips(classesList) {
  const container = document.getElementById('classes-chips-list');
  if (!container) return;
  const classes = classesList || getCachedClasses();
  container.innerHTML = '';

  if (classes.length === 0) {
    container.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem; padding: 0.5rem;">No classes configured. Add one above or reset to defaults.</span>';
    return;
  }

  classes.forEach(c => {
    const chip = document.createElement('div');
    chip.style.cssText = 'display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.3rem 0.75rem; border-radius: 999px; font-size: 0.85rem; font-weight: 600; background: var(--card-bg); border: 1px solid var(--border-color); color: var(--text-main);';
    chip.innerHTML = `
      <span>${escapeHtml(c)}</span>
      <button type="button" onclick="handleDeleteClass('${escapeHtml(c)}')" title="Remove ${escapeHtml(c)}" style="background: none; border: none; color: var(--danger); cursor: pointer; font-size: 1.15rem; line-height: 1; padding: 0 0 0 4px; display: inline-flex; align-items: center;" onmouseover="this.style.opacity='0.6'" onmouseout="this.style.opacity='1'">&times;</button>
    `;
    container.appendChild(chip);
  });
}

/**
 * Reset Classes to Defaults
 */
async function handleResetClassesToDefaults() {
  if (!confirm('Are you sure you want to reset the classes list to default (Class 1 to 10)?')) return;
  try {
    await resetGlobalClassesToDefaults();
    await refreshAdminClassDropdowns();
    toast('Classes reset to defaults (Class 1 to 10)!', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

/**
 * Add New Class handler
 */
async function handleAddNewClass(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('new-class-input');
  const btn = document.getElementById('btn-submit-add-class');
  if (!input) return;
  const val = input.value.trim();
  if (!val) return;

  if (btn) btn.disabled = true;
  try {
    const formatted = formatClassName(val);
    await addGlobalClass(val);
    input.value = '';
    await refreshAdminClassDropdowns();

    // If test modal is open, auto-select the newly added class
    const modalSelect = document.getElementById('test-class-select');
    if (modalSelect && document.getElementById('test-modal').style.display !== 'none') {
      modalSelect.value = formatted;
    }

    toast(`Class "${formatted}" added successfully!`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * Delete Custom Class handler
 */
async function handleDeleteClass(className) {
  if (!confirm(`Are you sure you want to remove "${className}"?`)) return;
  try {
    await removeGlobalClass(className);
    await refreshAdminClassDropdowns();
    toast(`Class "${className}" removed.`, 'info');
  } catch (err) {
    toast(err.message, 'error');
  }
}

/**
 * ========================================================
 * DYNAMIC SCHOOL MANAGEMENT FOR INTER-SCHOOL COMPETITION
 * ========================================================
 */

/**
 * Refresh School dropdowns and chips in Teacher Dashboard
 */
async function refreshAdminSchoolDropdowns() {
  const schools = await fetchGlobalSchools();
  const schoolSelect = document.getElementById('result-school-filter');
  if (schoolSelect) {
    populateSchoolSelect(schoolSelect, resultSchoolFilter, { includeAll: true, allLabel: 'All Schools' });
  }
  renderSchoolsChips(schools);
}

/**
 * Open Manage Schools Modal
 */
function openAddSchoolModal() {
  const modal = document.getElementById('add-school-modal');
  if (!modal) return;
  modal.style.display = 'flex';
  const input = document.getElementById('new-school-input');
  if (input) {
    input.value = '';
    setTimeout(() => input.focus(), 100);
  }
  renderSchoolsChips();
}

/**
 * Close Manage Schools Modal
 */
function closeAddSchoolModal() {
  const modal = document.getElementById('add-school-modal');
  if (modal) modal.style.display = 'none';
}

/**
 * Render participating schools as chips with delete option for any school
 */
function renderSchoolsChips(schoolsList) {
  const container = document.getElementById('schools-chips-list');
  if (!container) return;
  const schools = schoolsList || getCachedSchools();
  container.innerHTML = '';

  if (schools.length === 0) {
    container.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem; padding: 0.5rem;">No schools configured. Add participating schools above or reset to defaults.</span>';
    return;
  }

  schools.forEach(s => {
    const chip = document.createElement('div');
    chip.style.cssText = 'display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.35rem 0.8rem; border-radius: 999px; font-size: 0.85rem; font-weight: 500; background: var(--card-bg); border: 1px solid var(--border-color); color: var(--text-main);';
    chip.innerHTML = `
      <span>🏫 <strong>${escapeHtml(s)}</strong></span>
      <button type="button" onclick="handleDeleteSchool('${escapeHtml(s)}')" title="Remove ${escapeHtml(s)}" style="background: none; border: none; color: var(--danger); cursor: pointer; font-size: 1.15rem; line-height: 1; padding: 0 0 0 4px; display: inline-flex; align-items: center;" onmouseover="this.style.opacity='0.6'" onmouseout="this.style.opacity='1'">&times;</button>
    `;
    container.appendChild(chip);
  });
}

/**
 * Reset Schools to Defaults
 */
async function handleResetSchoolsToDefaults() {
  if (!confirm('Are you sure you want to reset participating schools to defaults?')) return;
  try {
    await resetGlobalSchoolsToDefaults();
    await refreshAdminSchoolDropdowns();
    toast('Schools reset to defaults!', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

/**
 * Add New School handler
 */
async function handleAddNewSchool(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('new-school-input');
  const btn = document.getElementById('btn-submit-add-school');
  if (!input) return;
  const val = input.value.trim();
  if (!val) return;

  if (btn) btn.disabled = true;
  try {
    await addGlobalSchool(val);
    input.value = '';
    await refreshAdminSchoolDropdowns();
    toast(`School "${val}" added successfully!`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * Delete Custom School handler
 */
async function handleDeleteSchool(schoolName) {
  if (!confirm(`Are you sure you want to remove "${schoolName}"?`)) return;
  try {
    await removeGlobalSchool(schoolName);
    await refreshAdminSchoolDropdowns();
    toast(`School "${schoolName}" removed.`, 'info');
  } catch (err) {
    toast(err.message, 'error');
  }
}

/**
 * Tab Navigation
 */
function switchAdminTab(tabName) {
  const tabs = ['tests', 'questions', 'results'];
  tabs.forEach(t => {
    const btn = document.getElementById(`tab-btn-${t}`);
    const pane = document.getElementById(`tab-content-${t}`);
    if (btn) btn.classList.toggle('active', t === tabName);
    if (pane) pane.style.display = t === tabName ? 'block' : 'none';
  });

  if (tabName === 'questions' && selectedTestId) {
    loadQuestionsForSelectedTest();
  } else if (tabName === 'results' && selectedTestId) {
    loadResultsForSelectedTest();
  }
}

/**
 * Load All Tests from Database
 */
async function loadAllTests() {
  const sb = getSupabase();
  if (!sb) return;

  try {
    // 1. Fetch tests (support target_class column)
    let tests = [];
    try {
      const { data, error } = await sb
        .from('tests')
        .select('id, title, target_class, duration_minutes, max_violations, is_active, show_score, created_at')
        .order('created_at', { ascending: false });
      if (error) throw error;
      tests = data || [];
    } catch (e) {
      // Fallback if target_class column not created yet
      const { data, error } = await sb
        .from('tests')
        .select('id, title, duration_minutes, max_violations, is_active, show_score, created_at')
        .order('created_at', { ascending: false });
      if (error) throw error;
      tests = data || [];
    }

    allTests = (tests || []).map(t => ({
      ...t,
      target_class: t.target_class || 'ALL'
    }));

    // 2. Fetch question count per test
    const { data: qCounts, error: qErr } = await sb
      .from('questions')
      .select('test_id');

    lastCountsMap = {};
    if (!qErr && qCounts) {
      qCounts.forEach(q => {
        lastCountsMap[q.test_id] = (lastCountsMap[q.test_id] || 0) + 1;
      });
    }

    renderTestsTable(lastCountsMap);
    populateTestSelector();

    // If no test is selected yet, select the first one
    if (!selectedTestId && allTests.length > 0) {
      handleSelectTest(allTests[0].id);
    }
  } catch (err) {
    if (err.message && err.message.includes('public.tests')) {
      toast('Database tables missing! Please run the SQL migration in Supabase SQL Editor.', 'error', 8000);
    } else {
      toast('Failed to load tests: ' + err.message, 'error');
    }
  }
}

/**
 * Filter Tests Table by Target Class (Class 1 to 10)
 */
function handleFilterTestsByClass(classVal) {
  selectedTestClassFilter = classVal;
  renderTestsTable(lastCountsMap);
}

/**
 * Render Tests Table in Tab 1
 */
function renderTestsTable(countsMap) {
  const tbody = document.getElementById('tests-table-body');
  tbody.innerHTML = '';

  const filteredTests = allTests.filter(test => {
    if (selectedTestClassFilter === 'ALL') return true;
    return isClassMatch(test.target_class, selectedTestClassFilter);
  });

  if (filteredTests.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align: center; color: var(--text-muted); padding: 2rem;">
          No tests found for ${selectedTestClassFilter === 'ALL' ? 'any class' : escapeHtml(formatClassName(selectedTestClassFilter))}. Click "+ Create Test" above to prepare an examination.
        </td>
      </tr>
    `;
    return;
  }

  filteredTests.forEach(test => {
    const qCount = countsMap[test.id] || 0;
    const isZeroActive = test.is_active && qCount === 0;

    const classBadgeHtml = test.target_class && test.target_class !== 'ALL'
      ? `<span class="badge badge-info" style="font-weight: 700;">${escapeHtml(formatClassName(test.target_class))}</span>`
      : `<span class="badge badge-secondary">All Classes</span>`;

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <strong style="color: var(--text-main); font-size: 0.95rem;">${escapeHtml(test.title)}</strong>
        ${isZeroActive ? '<br><span class="badge badge-danger" style="margin-top: 4px;">⚠️ Active with 0 questions!</span>' : ''}
      </td>
      <td>${classBadgeHtml}</td>
      <td>${test.duration_minutes} Mins</td>
      <td>${test.max_violations}</td>
      <td>
        ${test.show_score ? '<span class="badge badge-success">Visible</span>' : '<span class="badge badge-warning">Hidden</span>'}
      </td>
      <td>
        <button class="btn btn-sm ${test.is_active ? 'btn-success' : 'btn-secondary'}" onclick="toggleTestStatus('${test.id}', ${test.is_active})">
          ${test.is_active ? '✓ Active' : '✕ Inactive'}
        </button>
      </td>
      <td>
        <span class="badge ${qCount > 0 ? 'badge-info' : 'badge-warning'}">${qCount} Questions</span>
      </td>
      <td style="text-align: right;">
        <button class="btn btn-secondary btn-sm" onclick="handleSelectTest('${test.id}'); switchAdminTab('questions');" title="Manage Questions">
          Manage Questions
        </button>
        <button class="btn btn-secondary btn-sm" onclick="openEditTestModal('${test.id}')" title="Edit Test">
          ✏️
        </button>
        <button class="btn btn-secondary btn-sm" onclick="deleteTest('${test.id}')" style="color: var(--danger);" title="Delete Test">
          🗑️
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

/**
 * Populate Global Test Selector Dropdown
 */
function populateTestSelector() {
  const select = document.getElementById('global-test-select');
  select.innerHTML = '';

  if (allTests.length === 0) {
    select.innerHTML = '<option value="">-- No tests available --</option>';
    return;
  }

  allTests.forEach(test => {
    const opt = document.createElement('option');
    opt.value = test.id;
    const classLabel = test.target_class && test.target_class !== 'ALL' ? `[Class ${test.target_class}] ` : '';
    opt.textContent = `${classLabel}${test.title} (${test.is_active ? 'Active' : 'Inactive'})`;
    if (test.id === selectedTestId) {
      opt.selected = true;
    }
    select.appendChild(opt);
  });
}

/**
 * Handle Switching Selected Test Globally
 */
function handleSelectTest(testId) {
  selectedTestId = testId;
  const select = document.getElementById('global-test-select');
  if (select) select.value = testId;

  // Refresh questions & results if visible
  const activeTab = document.querySelector('.admin-tab.active');
  const activeTabId = activeTab ? activeTab.id : '';

  if (activeTabId === 'tab-btn-questions') {
    loadQuestionsForSelectedTest();
  } else if (activeTabId === 'tab-btn-results') {
    loadResultsForSelectedTest();
  }
}

/**
 * Toggle Active Status of a Test
 */
async function toggleTestStatus(testId, currentStatus) {
  const sb = getSupabase();
  if (!sb) return;

  try {
    const { error } = await sb
      .from('tests')
      .update({ is_active: !currentStatus })
      .eq('id', testId);

    if (error) throw error;
    toast(`Test marked as ${!currentStatus ? 'Active' : 'Inactive'}.`, 'success');
    await loadAllTests();
  } catch (err) {
    toast('Failed to update status: ' + err.message, 'error');
  }
}

/**
 * Create / Edit Test Modal Handlers
 */
function openCreateTestModal() {
  document.getElementById('test-modal-title').textContent = 'Create New Examination';
  document.getElementById('modal-test-id').value = '';
  document.getElementById('test-title-input').value = '';
  const classSelect = document.getElementById('test-class-select');
  if (classSelect) {
    populateClassSelect(classSelect, selectedTestClassFilter !== 'ALL' ? selectedTestClassFilter : 'ALL', { includeAll: true, allLabel: 'All Classes (Common)' });
  }
  document.getElementById('test-duration-input').value = 30;
  document.getElementById('test-violations-input').value = 3;
  document.getElementById('test-active-input').checked = true;
  document.getElementById('test-showscore-input').checked = true;
  document.getElementById('test-modal').style.display = 'flex';
}

function openEditTestModal(testId) {
  const test = allTests.find(t => t.id === testId);
  if (!test) return;

  document.getElementById('test-modal-title').textContent = 'Edit Examination';
  document.getElementById('modal-test-id').value = test.id;
  document.getElementById('test-title-input').value = test.title;
  const classSelect = document.getElementById('test-class-select');
  if (classSelect) {
    populateClassSelect(classSelect, test.target_class || 'ALL', { includeAll: true, allLabel: 'All Classes (Common)' });
  }
  document.getElementById('test-duration-input').value = test.duration_minutes;
  document.getElementById('test-violations-input').value = test.max_violations;
  document.getElementById('test-active-input').checked = test.is_active;
  document.getElementById('test-showscore-input').checked = test.show_score;
  document.getElementById('test-modal').style.display = 'flex';
}

function closeTestModal() {
  document.getElementById('test-modal').style.display = 'none';
}

async function handleSaveTest(e) {
  e.preventDefault();
  const sb = getSupabase();
  if (!sb) return;

  const testId = document.getElementById('modal-test-id').value;
  const title = document.getElementById('test-title-input').value.trim();
  const target_class = document.getElementById('test-class-select') ? document.getElementById('test-class-select').value : 'ALL';
  const duration_minutes = parseInt(document.getElementById('test-duration-input').value, 10);
  const max_violations = parseInt(document.getElementById('test-violations-input').value, 10);
  const is_active = document.getElementById('test-active-input').checked;
  const show_score = document.getElementById('test-showscore-input').checked;

  const btn = document.getElementById('btn-save-test');
  btn.disabled = true;

  try {
    if (testId) {
      // Update
      let err = null;
      try {
        const res = await sb
          .from('tests')
          .update({ title, target_class, duration_minutes, max_violations, is_active, show_score })
          .eq('id', testId);
        err = res.error;
      } catch (e) { err = e; }

      // Fallback if target_class column doesn't exist yet
      if (err) {
        const { error: fbErr } = await sb
          .from('tests')
          .update({ title, duration_minutes, max_violations, is_active, show_score })
          .eq('id', testId);
        if (fbErr) throw fbErr;
      }

      toast('Examination updated successfully!', 'success');
    } else {
      // Create
      let newTest = null;
      try {
        const res = await sb
          .from('tests')
          .insert([{ title, target_class, duration_minutes, max_violations, is_active, show_score }])
          .select()
          .single();
        if (!res.error && res.data) {
          newTest = res.data;
        } else if (res.error) {
          throw res.error;
        }
      } catch (e) {
        // Fallback without target_class
        const { data, error } = await sb
          .from('tests')
          .insert([{ title, duration_minutes, max_violations, is_active, show_score }])
          .select()
          .single();
        if (error) throw error;
        newTest = data;
      }

      toast('New examination created successfully!', 'success');
      if (newTest) selectedTestId = newTest.id;
    }

    closeTestModal();
    await loadAllTests();
  } catch (err) {
    toast('Error saving test: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

/**
 * Delete a Test (Cascades to questions and attempts)
 */
async function deleteTest(testId) {
  const test = allTests.find(t => t.id === testId);
  if (!test) return;

  if (!confirm(`Are you sure you want to permanently delete "${test.title}"? All associated questions and student results will be removed!`)) {
    return;
  }

  const sb = getSupabase();
  if (!sb) return;

  try {
    const { error } = await sb.from('tests').delete().eq('id', testId);
    if (error) throw error;

    toast('Examination deleted successfully.', 'success');
    if (selectedTestId === testId) {
      selectedTestId = null;
    }
    await loadAllTests();
  } catch (err) {
    toast('Failed to delete test: ' + err.message, 'error');
  }
}

/* ==========================================================================
   TAB 2: QUESTIONS MANAGEMENT
   ========================================================================== */

/**
 * Load Questions and Answer Keys for selected test
 */
async function loadQuestionsForSelectedTest() {
  if (!selectedTestId) return;
  const sb = getSupabase();
  if (!sb) return;

  const countBadge = document.getElementById('q-total-count');
  const tbody = document.getElementById('questions-table-body');
  const zeroWarning = document.getElementById('zero-questions-warning');

  tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 2rem;">Loading questions...</td></tr>`;

  try {
    // 1. Fetch questions
    const { data: questions, error: qErr } = await sb
      .from('questions')
      .select('id, test_id, set_name, position, question_text, options, marks')
      .eq('test_id', selectedTestId)
      .order('position', { ascending: true })
      .order('id', { ascending: true });

    if (qErr) throw qErr;

    // 2. Fetch answer keys (Admin only RLS allows this!)
    const { data: keys, error: kErr } = await sb
      .from('answer_keys')
      .select('question_id, correct_index');

    const keyMap = {};
    if (!kErr && keys) {
      keys.forEach(k => {
        keyMap[k.question_id] = k.correct_index;
      });
    }

    currentQuestions = (questions || []).map(q => ({
      ...q,
      set_name: q.set_name || 'A',
      correct_index: keyMap[q.id] !== undefined ? keyMap[q.id] : 0
    }));

    countBadge.textContent = currentQuestions.length;

    // Check zero questions warning
    const test = allTests.find(t => t.id === selectedTestId);
    if (test && test.is_active && currentQuestions.length === 0) {
      zeroWarning.style.display = 'block';
    } else {
      zeroWarning.style.display = 'none';
    }

    renderQuestionsTable();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--danger); padding: 2rem;">Error: ${escapeHtml(err.message)}</td></tr>`;
  }
}

/**
 * Filter questions by set
 */
function filterQuestionsBySet(setName) {
  selectedSetFilter = setName;
  renderQuestionsTable();
}

/**
 * Render Questions List
 */
function renderQuestionsTable() {
  const tbody = document.getElementById('questions-table-body');
  tbody.innerHTML = '';

  const visibleQuestions = currentQuestions.filter(q => {
    if (selectedSetFilter === 'ALL') return true;
    return q.set_name === selectedSetFilter || q.set_name === 'ALL';
  });

  if (visibleQuestions.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align: center; color: var(--text-muted); padding: 2rem;">
          No questions found for the selected set. Use the form above or import via CSV.
        </td>
      </tr>
    `;
    return;
  }

  const letters = ['A', 'B', 'C', 'D'];

  visibleQuestions.forEach((q, idx) => {
    const rawOptions = Array.isArray(q.options) ? q.options : JSON.parse(q.options || '[]');
    const correctLetter = letters[q.correct_index] || 'A';
    const correctText = rawOptions[q.correct_index] || '';

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${idx + 1}</strong></td>
      <td>
        <span class="badge ${q.set_name === 'ALL' ? 'badge-info' : 'badge-warning'}">
          ${q.set_name === 'ALL' ? 'All Sets' : 'Set ' + q.set_name}
        </span>
      </td>
      <td style="max-width: 300px;">
        <strong>${escapeHtml(q.question_text)}</strong>
      </td>
      <td>
        <div style="font-size: 0.8rem; line-height: 1.4; color: var(--text-muted);">
          <div><strong>A:</strong> ${escapeHtml(rawOptions[0] || '')}</div>
          <div><strong>B:</strong> ${escapeHtml(rawOptions[1] || '')}</div>
          <div><strong>C:</strong> ${escapeHtml(rawOptions[2] || '')}</div>
          <div><strong>D:</strong> ${escapeHtml(rawOptions[3] || '')}</div>
        </div>
      </td>
      <td>
        <span class="badge badge-success">
          Option ${correctLetter}: ${escapeHtml(correctText)}
        </span>
      </td>
      <td>${q.marks}</td>
      <td style="text-align: right;">
        <button class="btn btn-secondary btn-sm" onclick="editQuestion('${q.id}')">✏️</button>
        <button class="btn btn-secondary btn-sm" onclick="deleteQuestion('${q.id}')" style="color: var(--danger);">🗑️</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

/**
 * Save Single Question (Create or Edit)
 */
async function handleSaveQuestion(e) {
  e.preventDefault();
  if (!selectedTestId) {
    toast('Please select a test first.', 'warning');
    return;
  }

  const sb = getSupabase();
  if (!sb) return;

  const qId = document.getElementById('edit-question-id').value;
  const set_name = (document.getElementById('q-set-select') && document.getElementById('q-set-select').value) || 'A';
  const question_text = document.getElementById('q-text-input').value.trim();
  const options = [
    document.getElementById('q-opt-0').value.trim(),
    document.getElementById('q-opt-1').value.trim(),
    document.getElementById('q-opt-2').value.trim(),
    document.getElementById('q-opt-3').value.trim()
  ];
  const correct_index = parseInt(document.getElementById('q-correct-select').value, 10);
  const marks = parseInt(document.getElementById('q-marks-input').value, 10) || 1;

  const btn = document.getElementById('btn-save-question');
  btn.disabled = true;

  try {
    if (qId) {
      // 1. Update questions table
      const { error: qErr } = await sb
        .from('questions')
        .update({ set_name, question_text, options, marks })
        .eq('id', qId);
      if (qErr) throw qErr;

      // 2. Upsert answer_keys table
      const { error: kErr } = await sb
        .from('answer_keys')
        .upsert({ question_id: qId, correct_index });
      if (kErr) throw kErr;

      toast('Question updated successfully!', 'success');
    } else {
      // 1. Insert into questions table
      const position = currentQuestions.length;
      const { data: newQ, error: qErr } = await sb
        .from('questions')
        .insert([{ test_id: selectedTestId, set_name, question_text, options, marks, position }])
        .select()
        .single();
      if (qErr) throw qErr;

      // 2. Insert into answer_keys table
      const { error: kErr } = await sb
        .from('answer_keys')
        .insert([{ question_id: newQ.id, correct_index }]);
      if (kErr) throw kErr;

      toast('Question added successfully!', 'success');
    }

    resetQuestionForm();
    await loadQuestionsForSelectedTest();
    await loadAllTests();
  } catch (err) {
    toast('Failed to save question: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

/**
 * Edit Question in Form
 */
function editQuestion(questionId) {
  const q = currentQuestions.find(item => item.id === questionId);
  if (!q) return;

  document.getElementById('question-form-title').textContent = 'Edit Question';
  document.getElementById('edit-question-id').value = q.id;
  if (document.getElementById('q-set-select')) {
    document.getElementById('q-set-select').value = q.set_name || 'A';
  }
  document.getElementById('q-text-input').value = q.question_text;

  const rawOpts = Array.isArray(q.options) ? q.options : JSON.parse(q.options || '[]');
  document.getElementById('q-opt-0').value = rawOpts[0] || '';
  document.getElementById('q-opt-1').value = rawOpts[1] || '';
  document.getElementById('q-opt-2').value = rawOpts[2] || '';
  document.getElementById('q-opt-3').value = rawOpts[3] || '';

  document.getElementById('q-correct-select').value = q.correct_index;
  document.getElementById('q-marks-input').value = q.marks;

  document.getElementById('btn-cancel-edit').style.display = 'inline-flex';
  window.scrollTo({ top: 100, behavior: 'smooth' });
}

function resetQuestionForm() {
  document.getElementById('question-form-title').textContent = 'Add New Question';
  document.getElementById('edit-question-id').value = '';
  if (document.getElementById('q-set-select')) {
    document.getElementById('q-set-select').value = 'A';
  }
  document.getElementById('q-text-input').value = '';
  document.getElementById('q-opt-0').value = '';
  document.getElementById('q-opt-1').value = '';
  document.getElementById('q-opt-2').value = '';
  document.getElementById('q-opt-3').value = '';
  document.getElementById('q-correct-select').value = '0';
  document.getElementById('q-marks-input').value = '1';
  document.getElementById('btn-cancel-edit').style.display = 'none';
}

/**
 * Delete Question
 */
async function deleteQuestion(questionId) {
  if (!confirm('Are you sure you want to delete this question?')) return;
  const sb = getSupabase();
  if (!sb) return;

  try {
    const { error } = await sb.from('questions').delete().eq('id', questionId);
    if (error) throw error;
    toast('Question deleted successfully.', 'success');
    await loadQuestionsForSelectedTest();
    await loadAllTests();
  } catch (err) {
    toast('Failed to delete question: ' + err.message, 'error');
  }
}

/* ==========================================================================
   CSV BULK IMPORT HANDLERS
   ========================================================================== */

function handleCsvFile(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (event) => {
    previewCsvContent(event.target.result);
  };
  reader.readAsText(file);
}

function previewPastedCsv() {
  const text = document.getElementById('csv-paste-area').value.trim();
  if (!text) {
    toast('Please enter or paste CSV text first.', 'warning');
    return;
  }
  previewCsvContent(text);
}

/**
 * Parse & Preview CSV Content
 */
function previewCsvContent(csvText) {
  const rawRows = parseCSV(csvText);
  if (!rawRows || rawRows.length === 0) {
    toast('CSV file appears to be empty.', 'warning');
    return;
  }

  parsedCsvQuestions = [];
  const previewTbody = document.getElementById('csv-preview-tbody');
  previewTbody.innerHTML = '';

  let validCount = 0;
  let skippedCount = 0;

  // Check if first row is header
  let startIndex = 0;
  const first = rawRows[0];
  if (first[0] && (first[0].toLowerCase().includes('question') || first[0].toLowerCase() === 'q')) {
    startIndex = 1;
  }

  const letterToIndex = { 'A': 0, 'B': 1, 'C': 2, 'D': 3, '0': 0, '1': 1, '2': 2, '3': 3 };

  for (let i = startIndex; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (row.length < 6) {
      skippedCount++;
      continue;
    }

    let setName = 'A';
    let qText = '';
    let optA = '', optB = '', optC = '', optD = '';
    let correctRaw = '';
    let marksRaw = 1;

    // Check if row has Set as first column (e.g. Set,Question,A,B,C,D,Correct,Marks)
    const firstColUpper = String(row[0]).trim().toUpperCase();
    if (['A', 'B', 'C', 'D', 'ALL'].includes(firstColUpper) && row.length >= 7) {
      setName = firstColUpper;
      qText = row[1];
      optA = row[2];
      optB = row[3];
      optC = row[4];
      optD = row[5];
      correctRaw = String(row[6]).trim().toUpperCase();
      marksRaw = row[7] ? parseInt(row[7], 10) : 1;
    } else {
      qText = row[0];
      optA = row[1];
      optB = row[2];
      optC = row[3];
      optD = row[4];
      correctRaw = String(row[5]).trim().toUpperCase();
      marksRaw = row[6] ? parseInt(row[6], 10) : 1;
    }

    const marks = isNaN(marksRaw) || marksRaw <= 0 ? 1 : marksRaw;

    if (!qText || !optA || !optB || !optC || !optD || letterToIndex[correctRaw] === undefined) {
      skippedCount++;
      continue;
    }

    validCount++;
    const correctIndex = letterToIndex[correctRaw];
    const qObj = {
      set_name: setName,
      question_text: qText,
      options: [optA, optB, optC, optD],
      correct_index: correctIndex,
      marks: marks
    };
    parsedCsvQuestions.push(qObj);

    // Add to preview table
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${validCount}</td>
      <td>
        <span class="badge ${setName === 'ALL' ? 'badge-info' : 'badge-warning'}">Set ${setName}</span>
        <strong>${escapeHtml(qText)}</strong>
      </td>
      <td>${escapeHtml(optA)} | ${escapeHtml(optB)} | ${escapeHtml(optC)} | ${escapeHtml(optD)}</td>
      <td><span class="badge badge-success">Option ${['A','B','C','D'][correctIndex]}</span></td>
      <td>${marks}</td>
      <td><span class="badge badge-success">Valid</span></td>
    `;
    previewTbody.appendChild(tr);
  }

  // Summary
  const previewBox = document.getElementById('csv-preview-box');
  const summaryBadge = document.getElementById('csv-summary-badge');
  const importBtn = document.getElementById('btn-import-csv');
  const importCountLabel = document.getElementById('import-count-label');

  previewBox.style.display = 'block';
  summaryBadge.innerHTML = `
    <span class="badge badge-success">Valid Questions: ${validCount}</span>
    <span class="badge badge-warning">Skipped / Invalid: ${skippedCount}</span>
  `;

  if (validCount > 0) {
    importBtn.style.display = 'inline-flex';
    importCountLabel.textContent = validCount;
  } else {
    importBtn.style.display = 'none';
    toast('No valid questions found in the CSV data.', 'error');
  }
}

/**
 * Import Valid Parsed CSV Questions into Supabase
 */
async function importParsedCsv() {
  if (!selectedTestId) {
    toast('Please select an examination first.', 'warning');
    return;
  }
  if (!parsedCsvQuestions || parsedCsvQuestions.length === 0) {
    toast('No valid questions available to import.', 'warning');
    return;
  }

  const sb = getSupabase();
  if (!sb) return;

  const btn = document.getElementById('btn-import-csv');
  btn.disabled = true;
  btn.textContent = 'Importing...';

  try {
    const currentCount = currentQuestions.length;

    const questionsToInsert = parsedCsvQuestions.map((q, idx) => ({
      test_id: selectedTestId,
      set_name: q.set_name || 'A',
      position: currentCount + idx,
      question_text: q.question_text,
      options: q.options,
      marks: q.marks
    }));

    const { data: insertedQuestions, error: qErr } = await sb
      .from('questions')
      .insert(questionsToInsert)
      .select('id, position');

    if (qErr) throw qErr;

    // Map answer keys
    insertedQuestions.sort((a, b) => a.position - b.position);

    const answerKeysToInsert = insertedQuestions.map((iq, idx) => ({
      question_id: iq.id,
      correct_index: parsedCsvQuestions[idx].correct_index
    }));

    const { error: kErr } = await sb
      .from('answer_keys')
      .insert(answerKeysToInsert);

    if (kErr) throw kErr;

    toast(`${insertedQuestions.length} questions imported successfully!`, 'success', 5000);

    // Reset CSV fields
    document.getElementById('csv-file-input').value = '';
    document.getElementById('csv-paste-area').value = '';
    document.getElementById('csv-preview-box').style.display = 'none';
    btn.style.display = 'none';
    parsedCsvQuestions = [];

    await loadQuestionsForSelectedTest();
    await loadAllTests();
  } catch (err) {
    toast('Failed to import CSV: ' + err.message, 'error', 6000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Import Valid Questions';
  }
}

/* ==========================================================================
   TAB 3: RESULTS MANAGEMENT
   ========================================================================== */

/**
 * Load Student Attempts / Results for selected test
 */
async function loadResultsForSelectedTest() {
  if (!selectedTestId) return;
  const sb = getSupabase();
  if (!sb) return;

  const tbody = document.getElementById('results-table-body');
  tbody.innerHTML = `<tr><td colspan="10" style="text-align: center; padding: 2rem;">Loading student submissions...</td></tr>`;

  try {
    // 1. Fetch all attempts for selected test (including auto-submitted and abandoned)
    const { data: attempts, error: attErr } = await sb
      .from('attempts')
      .select('id, test_id, user_id, assigned_set, started_at, submitted_at, score, total, violations, auto_submitted, late, answers')
      .eq('test_id', selectedTestId)
      .order('score', { ascending: false });

    if (attErr) throw attErr;

    if (!attempts || attempts.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="10" style="text-align: center; color: var(--text-muted); padding: 2rem;">
            No student submissions recorded yet for this examination.
          </td>
        </tr>
      `;
      currentResults = [];
      return;
    }

    // Ensure questions and answer keys are available to auto-grade any un-graded / abandoned attempt
    let answerKeyMap = null;
    let questionsForScoring = null;
    const hasUngradedAttempts = (attempts || []).some(a => a.score === null || a.total === null);

    if (hasUngradedAttempts) {
      try {
        const { data: qData } = await sb
          .from('questions')
          .select('id, marks')
          .eq('test_id', selectedTestId);
        const { data: kData } = await sb
          .from('answer_keys')
          .select('question_id, correct_index');
        if (qData && kData) {
          questionsForScoring = qData;
          answerKeyMap = {};
          kData.forEach(k => { answerKeyMap[k.question_id] = k.correct_index; });
        }
      } catch (_) {}
    }

    // 2. Fetch student metadata from local server API (has full_name, class_name, section)
    const studentMetaMap = {};
    try {
      const metaRes = await fetch(apiUrl('/api/students'));
      if (metaRes.ok) {
        const metaJson = await metaRes.json();
        (metaJson.students || []).forEach(s => {
          studentMetaMap[s.id] = s;
        });
      }
    } catch (_) {}

    // 3. Fallback: Fetch profiles from public.profiles
    const userIds = attempts.map(a => a.user_id);
    const { data: profiles, error: profErr } = await sb
      .from('profiles')
      .select('id, full_name, student1_name, student2_name, school_name, class_name')
      .in('id', userIds);

    const profMap = {};
    if (!profErr && profiles) {
      profiles.forEach(p => {
        profMap[p.id] = p;
      });
    }

    currentResults = attempts.map(a => {
      const meta = studentMetaMap[a.user_id] || {};
      const prof = profMap[a.user_id] || {};
      const s1 = meta.student1_name || prof.student1_name || meta.full_name || prof.full_name || 'Student ' + a.user_id.slice(0, 6);
      const s2 = meta.student2_name || prof.student2_name || '';
      const fullName = s2 ? `${s1} & ${s2}` : s1;
      const school = meta.school_name || prof.school_name || 'N/A';
      const className = meta.class_name || prof.class_name || 'N/A';

      // Auto-compute score and total marks if attempt was abandoned before submit_attempt finalized
      let score = a.score;
      let total = a.total;

      if ((score === null || total === null) && questionsForScoring && answerKeyMap) {
        let earned = 0;
        let tot = 0;
        let ans = a.answers;
        if (typeof ans === 'string') {
          try { ans = JSON.parse(ans); } catch (_) { ans = {}; }
        }
        ans = ans || {};
        questionsForScoring.forEach(q => {
          const m = q.marks || 1;
          tot += m;
          const chosen = ans[q.id];
          if (chosen !== undefined && chosen !== null && Number(chosen) === answerKeyMap[q.id]) {
            earned += m;
          }
        });
        score = earned;
        total = tot;
      }

      const durSec = calculateDurationSeconds(a.started_at, a.submitted_at || a.started_at);

      return {
        ...a,
        score: score !== null ? score : 0,
        total: total !== null ? total : 0,
        student1_name: s1,
        student2_name: s2,
        student_name: fullName,
        school_name: school,
        class_name: className,
        time_taken_seconds: durSec,
        time_taken_display: formatDuration(durSec)
      };
    });

    renderResultsTable();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align: center; color: var(--danger); padding: 2rem;">Error: ${escapeHtml(err.message)}</td></tr>`;
  }
}

/**
 * Handle Real-time Results Filter Change (Search, Class, School, Sort)
 */
function handleResultsFilterChange() {
  const searchInput = document.getElementById('result-search-input');
  const classSelect = document.getElementById('result-class-filter');
  const schoolSelect = document.getElementById('result-school-filter');
  const sortSelect = document.getElementById('result-sort-select');

  resultSearchQuery = searchInput ? searchInput.value.trim() : '';
  resultClassFilter = classSelect ? classSelect.value : 'ALL';
  resultSchoolFilter = schoolSelect ? schoolSelect.value : 'ALL';
  resultSortType = sortSelect ? sortSelect.value : 'winner';

  renderResultsTable();
}

/**
 * Reset Results Filters
 */
function clearResultsFilter() {
  resultSearchQuery = '';
  resultClassFilter = 'ALL';
  resultSchoolFilter = 'ALL';
  resultSortType = 'winner';

  const searchInput = document.getElementById('result-search-input');
  const classSelect = document.getElementById('result-class-filter');
  const schoolSelect = document.getElementById('result-school-filter');
  const sortSelect = document.getElementById('result-sort-select');

  if (searchInput) searchInput.value = '';
  if (classSelect) classSelect.value = 'ALL';
  if (schoolSelect) schoolSelect.value = 'ALL';
  if (sortSelect) sortSelect.value = 'winner';

  renderResultsTable();
}

/**
 * Get Filtered & Ranked Results based on query, class, school, and winner ranking
 */
function getFilteredResults() {
  const q = resultSearchQuery.toLowerCase();

  const filtered = currentResults.filter(res => {
    // 1. Search filter (Student 1, Student 2, School Name or User ID)
    if (q) {
      const name = (res.student_name || '').toLowerCase();
      const s1 = (res.student1_name || '').toLowerCase();
      const s2 = (res.student2_name || '').toLowerCase();
      const school = (res.school_name || '').toLowerCase();
      const uid = (res.user_id || '').toLowerCase();
      if (!name.includes(q) && !s1.includes(q) && !s2.includes(q) && !school.includes(q) && !uid.includes(q)) return false;
    }

    // 2. Class filter (flexible matching: Class 11, 11, BCA, etc.)
    if (resultClassFilter !== 'ALL') {
      if (!isClassMatch(res.class_name, resultClassFilter)) return false;
    }

    // 3. School filter
    if (resultSchoolFilter !== 'ALL') {
      const sch = String(res.school_name || '').toLowerCase();
      if (sch !== resultSchoolFilter.toLowerCase()) return false;
    }

    return true;
  });

  // Sort by Winner Leaderboard (Highest Marks + Fastest Time) or Recent
  if (resultSortType === 'winner') {
    return sortResultsForLeaderboard(filtered);
  } else {
    filtered.sort((a, b) => {
      const dateA = a.submitted_at ? new Date(a.submitted_at).getTime() : 0;
      const dateB = b.submitted_at ? new Date(b.submitted_at).getTime() : 0;
      return dateB - dateA;
    });
    return filtered.map((item, idx) => ({ ...item, rank: idx + 1 }));
  }
}

/**
 * Render Results Table
 */
function renderResultsTable() {
  const tbody = document.getElementById('results-table-body');
  tbody.innerHTML = '';

  const filtered = getFilteredResults();

  // Update counter badge
  const countLabel = document.getElementById('results-count-label');
  if (countLabel) countLabel.textContent = filtered.length;

  // Show / hide reset button
  const resetBtn = document.getElementById('btn-clear-results-filter');
  if (resetBtn) {
    const hasActiveFilters = resultSearchQuery || resultClassFilter !== 'ALL' || resultSchoolFilter !== 'ALL' || resultSortType !== 'winner';
    resetBtn.style.display = hasActiveFilters ? 'inline-block' : 'none';
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" style="text-align: center; color: var(--text-muted); padding: 2.5rem;">
          No submissions match your search or filter criteria.
        </td>
      </tr>
    `;
    return;
  }

  filtered.forEach(res => {
    const total = res.total || 0;
    const score = res.score !== null ? res.score : 0;
    const percentage = total > 0 ? ((score / total) * 100).toFixed(1) + '%' : '0%';

    let rankBadge = '';
    if (res.rank === 1) {
      rankBadge = `<span class="badge badge-warning" style="font-weight: 800; font-size: 0.85rem; padding: 4px 8px; border: 1px solid #eab308; display: inline-flex; align-items: center; gap: 4px;">🥇 Rank 1 (Winner)</span>`;
    } else if (res.rank === 2) {
      rankBadge = `<span class="badge" style="background: #e2e8f0; color: #1e293b; font-weight: 800; font-size: 0.85rem; padding: 4px 8px; display: inline-flex; align-items: center; gap: 4px;">🥈 Rank 2</span>`;
    } else if (res.rank === 3) {
      rankBadge = `<span class="badge" style="background: #ffedd5; color: #9a3412; font-weight: 800; font-size: 0.85rem; padding: 4px 8px; display: inline-flex; align-items: center; gap: 4px;">🥉 Rank 3</span>`;
    } else {
      rankBadge = `<span class="badge badge-secondary" style="font-weight: 700; font-size: 0.85rem;">#${res.rank}</span>`;
    }

    const studentTeamHtml = res.student2_name
      ? `<div>
           <div style="font-weight: 700; color: var(--text-main); font-size: 0.95rem;">${escapeHtml(res.student1_name)}</div>
           <div style="font-size: 0.82rem; color: var(--text-muted);">&amp; <strong>${escapeHtml(res.student2_name)}</strong></div>
         </div>`
      : `<div><strong style="color: var(--text-main); font-size: 0.95rem;">${escapeHtml(res.student_name)}</strong></div>`;

    let submissionStatusHtml = '';
    if (!res.submitted_at) {
      submissionStatusHtml = `<span class="badge badge-warning" style="font-weight: 700; white-space: nowrap;">⚠️ Left Exam (Auto-Graded)</span>`;
    } else if (res.auto_submitted) {
      submissionStatusHtml = `
        <span class="badge badge-danger" style="font-weight: 700; white-space: nowrap;">⚠️ Auto-Submitted</span>
        <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">${formatDateTime(res.submitted_at)}</div>
      `;
    } else {
      submissionStatusHtml = `
        <span class="badge badge-success" style="font-weight: 600; white-space: nowrap;">✓ Completed</span>
        <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">${formatDateTime(res.submitted_at)}</div>
      `;
    }

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${rankBadge}</td>
      <td>${studentTeamHtml}</td>
      <td>
        <span class="badge badge-info" style="font-weight: 600; font-size: 0.82rem; white-space: normal; line-height: 1.3;">
          🏫 ${escapeHtml(res.school_name || 'N/A')}
        </span>
      </td>
      <td>
        <span class="badge badge-secondary" style="font-weight: 700;">
          ${escapeHtml(formatClassName(res.class_name || 'N/A'))}
        </span>
      </td>
      <td><strong style="font-size: 1rem; color: var(--text-main);">${score}</strong> <span style="font-size: 0.8rem; color: var(--text-muted);">/ ${total}</span></td>
      <td><span class="badge ${score > 0 ? 'badge-success' : 'badge-warning'}" style="font-weight: 700;">${percentage}</span></td>
      <td>
        <span style="font-weight: 700; color: var(--primary); font-size: 0.9rem;">
          ⏱️ ${escapeHtml(res.time_taken_display || '0s')}
        </span>
      </td>
      <td>
        <span class="badge ${res.violations > 0 ? 'badge-danger' : 'badge-info'}">
          ${res.violations} Violations
        </span>
      </td>
      <td>${submissionStatusHtml}</td>
      <td style="text-align: right; white-space: nowrap;">
        <button class="btn btn-primary btn-sm" onclick="viewStudentPaper('${res.id}')" title="Inspect Student's Paper and Answers">
          View Paper 📄
        </button>
        <button class="btn btn-secondary btn-sm" onclick="deleteAttempt('${res.id}', '${escapeHtml(res.student_name)}')" style="color: var(--danger); margin-left: 0.35rem;" title="Allow Retake (Delete Attempt)">
          Allow Retake
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

/**
 * View Detailed Student Exam Paper & Question-by-Question Answers
 */
async function viewStudentPaper(attemptId) {
  const attempt = currentResults.find(r => r.id === attemptId);
  if (!attempt) {
    toast('Student submission record not found.', 'error');
    return;
  }

  const modal = document.getElementById('paper-modal');
  const titleEl = document.getElementById('paper-modal-title');
  const subtitleEl = document.getElementById('paper-modal-subtitle');
  const statsEl = document.getElementById('paper-modal-stats');
  const listEl = document.getElementById('paper-modal-list');

  const test = allTests.find(t => t.id === attempt.test_id);
  const testTitle = test ? test.title : 'Examination';

  if (titleEl) titleEl.textContent = `Paper Review: ${attempt.student_name}`;
  if (subtitleEl) {
    subtitleEl.innerHTML = `
      <span>${escapeHtml(testTitle)}</span> &bull; 
      <span class="badge badge-info" style="font-weight: 600;">🏫 ${escapeHtml(attempt.school_name || 'N/A')}</span> &bull; 
      <strong>Class: ${escapeHtml(formatClassName(attempt.class_name || 'N/A'))}</strong> &bull; 
      <span class="badge badge-warning" style="font-weight: 700;">Set ${escapeHtml(attempt.assigned_set || 'A')}</span> &bull; 
      <span>⏱️ Time: ${escapeHtml(attempt.time_taken_display || '0s')}</span> &bull; 
      <span>Submitted: ${attempt.submitted_at ? formatDateTime(attempt.submitted_at) : 'Auto-Graded (Left Exam)'}</span>
      ${!attempt.submitted_at ? ' &bull; <span class="badge badge-warning" style="font-weight: 700;">Left Exam Mid-Test</span>' : ''}
      ${attempt.auto_submitted ? ' &bull; <span class="badge badge-danger" style="font-weight: 700;">Auto-Submitted</span>' : ''}
    `;
  }

  statsEl.innerHTML = '';
  listEl.innerHTML = '<div style="text-align: center; padding: 2rem; color: var(--text-muted);">Loading student paper answers...</div>';
  modal.style.display = 'flex';
  setPaperZoom(currentPaperZoom || 'normal');

  try {
    const sb = getSupabase();
    if (!sb) throw new Error('Supabase client not initialized');

    // 1. Ensure questions and answer keys for this test are loaded
    let testQuestions = currentQuestions;
    if (!testQuestions || testQuestions.length === 0 || testQuestions[0].test_id !== attempt.test_id) {
      const { data: questions, error: qErr } = await sb
        .from('questions')
        .select('id, test_id, set_name, position, question_text, options, marks')
        .eq('test_id', attempt.test_id)
        .order('position', { ascending: true })
        .order('id', { ascending: true });

      if (qErr) throw qErr;

      const { data: keys, error: kErr } = await sb
        .from('answer_keys')
        .select('question_id, correct_index');

      const keyMap = {};
      if (!kErr && keys) {
        keys.forEach(k => { keyMap[k.question_id] = k.correct_index; });
      }

      testQuestions = (questions || []).map(q => ({
        ...q,
        set_name: q.set_name || 'A',
        correct_index: keyMap[q.id] !== undefined ? keyMap[q.id] : 0
      }));
    }

    // 2. Parse student answers
    let studentAnswers = attempt.answers;
    if (typeof studentAnswers === 'string') {
      try { studentAnswers = JSON.parse(studentAnswers); } catch (_) { studentAnswers = {}; }
    }
    studentAnswers = studentAnswers || {};

    // 3. Filter questions for student's assigned set (with fallback to all)
    let paperQuestions = testQuestions.filter(q => q.set_name === attempt.assigned_set || q.set_name === 'ALL');
    if (paperQuestions.length === 0) {
      paperQuestions = testQuestions;
    }

    if (paperQuestions.length === 0) {
      listEl.innerHTML = '<div style="text-align: center; padding: 2rem; color: var(--text-muted);">No questions found for this test.</div>';
      return;
    }

    // 4. Calculate analytics
    let correctCount = 0;
    let incorrectCount = 0;
    let unattemptedCount = 0;
    let earnedMarks = 0;
    let totalMarks = 0;

    paperQuestions.forEach(q => {
      const qMarks = q.marks || 1;
      totalMarks += qMarks;
      const selectedIdx = studentAnswers[q.id];

      if (selectedIdx === undefined || selectedIdx === null) {
        unattemptedCount++;
      } else if (parseInt(selectedIdx, 10) === q.correct_index) {
        correctCount++;
        earnedMarks += qMarks;
      } else {
        incorrectCount++;
      }
    });

    const accuracy = paperQuestions.length > 0 ? Math.round((correctCount / paperQuestions.length) * 100) : 0;

    // Render Stats
    statsEl.innerHTML = `
      <div class="review-stat-card">
        <div class="review-stat-num" style="color: var(--primary);">${paperQuestions.length}</div>
        <div class="review-stat-label">Total Questions</div>
      </div>
      <div class="review-stat-card">
        <div class="review-stat-num" style="color: var(--success);">${correctCount}</div>
        <div class="review-stat-label">Correct</div>
      </div>
      <div class="review-stat-card">
        <div class="review-stat-num" style="color: var(--danger);">${incorrectCount}</div>
        <div class="review-stat-label">Incorrect</div>
      </div>
      <div class="review-stat-card">
        <div class="review-stat-num" style="color: var(--warning);">${unattemptedCount}</div>
        <div class="review-stat-label">Unattempted</div>
      </div>
      <div class="review-stat-card">
        <div class="review-stat-num" style="color: var(--text-main);">${attempt.score !== null ? attempt.score : earnedMarks} / ${attempt.total || totalMarks}</div>
        <div class="review-stat-label">Score (${accuracy}%)</div>
      </div>
      <div class="review-stat-card">
        <div class="review-stat-num" style="color: ${attempt.violations > 0 ? 'var(--danger)' : 'var(--success)'};">${attempt.violations}</div>
        <div class="review-stat-label">Violations</div>
      </div>
    `;

    // 5. Render Question Cards
    listEl.innerHTML = '';
    const letters = ['A', 'B', 'C', 'D'];

    paperQuestions.forEach((q, idx) => {
      const rawOptions = Array.isArray(q.options) ? q.options : JSON.parse(q.options || '[]');
      const selectedRaw = studentAnswers[q.id];
      const hasAnswered = selectedRaw !== undefined && selectedRaw !== null;
      const selectedIdx = hasAnswered ? parseInt(selectedRaw, 10) : null;
      const isCorrect = hasAnswered && selectedIdx === q.correct_index;

      let cardClass = 'review-card';
      let statusBadge = '';

      if (!hasAnswered) {
        cardClass += ' review-skipped';
        statusBadge = '<span class="badge badge-warning">⚠ Unattempted (0 Marks)</span>';
      } else if (isCorrect) {
        cardClass += ' review-correct';
        statusBadge = `<span class="badge badge-success">✓ Correct (+${q.marks || 1} Marks)</span>`;
      } else {
        cardClass += ' review-incorrect';
        statusBadge = '<span class="badge badge-danger">✕ Incorrect (0 Marks)</span>';
      }

      let optionsHtml = '';
      rawOptions.forEach((optText, optIdx) => {
        let optClass = 'review-option';
        let pillHtml = '';

        const isCorrectOpt = optIdx === q.correct_index;
        const isSelectedOpt = optIdx === selectedIdx;

        if (isCorrectOpt) {
          optClass += ' opt-correct';
          if (isSelectedOpt) {
            pillHtml = '<span class="review-pill review-pill-correct">✓ Student Selected (Correct)</span>';
          } else {
            pillHtml = '<span class="review-pill review-pill-correct">✓ Correct Key</span>';
          }
        } else if (isSelectedOpt) {
          optClass += ' opt-wrong-selected';
          pillHtml = '<span class="review-pill review-pill-wrong">✕ Student Selected (Wrong)</span>';
        }

        optionsHtml += `
          <div class="${optClass}">
            <div style="display: flex; align-items: center; gap: 0.65rem;">
              <strong style="width: 22px;">${letters[optIdx]}.</strong>
              <span>${escapeHtml(optText)}</span>
            </div>
            ${pillHtml}
          </div>
        `;
      });

      const card = document.createElement('div');
      card.className = cardClass;
      card.innerHTML = `
        <div class="review-header">
          <div style="display: flex; align-items: center; gap: 0.5rem;">
            <span style="font-weight: 700; color: var(--text-muted); font-size: 0.9rem;">Question ${idx + 1}</span>
            <span class="badge badge-info" style="font-size: 0.75rem;">Set ${escapeHtml(q.set_name || 'A')}</span>
          </div>
          ${statusBadge}
        </div>
        <div class="review-q-title" style="margin: 0.75rem 0;">${escapeHtml(q.question_text)}</div>
        <div class="review-options-list">
          ${optionsHtml}
        </div>
      `;
      listEl.appendChild(card);
    });

  } catch (err) {
    listEl.innerHTML = `<div style="text-align: center; padding: 2rem; color: var(--danger);">Failed to load student paper: ${escapeHtml(err.message)}</div>`;
  }
}

function closePaperModal() {
  const modal = document.getElementById('paper-modal');
  if (modal) modal.style.display = 'none';
  if (isPaperFullscreen) togglePaperFullscreen();
}

/**
 * Set Paper Review Zoom Level (normal, large, xlarge)
 */
function setPaperZoom(level) {
  currentPaperZoom = level;
  const modal = document.getElementById('paper-modal');
  if (!modal) return;

  modal.classList.remove('paper-zoom-normal', 'paper-zoom-large', 'paper-zoom-xlarge');
  modal.classList.add(`paper-zoom-${level}`);

  const btns = ['normal', 'large', 'xlarge'];
  btns.forEach(b => {
    const btn = document.getElementById(`btn-zoom-${b}`);
    if (btn) btn.classList.toggle('active', b === level);
  });
}

/**
 * Toggle Fullscreen / Maximize Paper Modal
 */
function togglePaperFullscreen() {
  isPaperFullscreen = !isPaperFullscreen;
  const content = document.getElementById('paper-modal-content');
  const btn = document.getElementById('btn-paper-fullscreen');

  if (content) {
    content.classList.toggle('paper-modal-fullscreen', isPaperFullscreen);
  }
  if (btn) {
    btn.innerHTML = isPaperFullscreen ? '🗗 Restore' : '⛶ Maximize';
    btn.title = isPaperFullscreen ? 'Normal size modal pe wapis jayein' : 'Badi screen (Full Screen) karein';
  }
}

/**
 * Delete Attempt to allow a student to retake test
 */
async function deleteAttempt(attemptId, studentName) {
  if (!confirm(`Are you sure you want to delete the attempt for ${studentName}? This will permit the student to retake the examination.`)) {
    return;
  }

  const sb = getSupabase();
  if (!sb) return;

  try {
    const { error } = await sb.from('attempts').delete().eq('id', attemptId);
    if (error) throw error;
    toast(`Attempt removed. The student may now retake the examination.`, 'success');
    await loadResultsForSelectedTest();
  } catch (err) {
    toast('Failed to delete attempt: ' + err.message, 'error');
  }
}

/**
 * Export Results to CSV File (Honors Class filter and Search)
 */
function exportResultsCSV() {
  const recordsToExport = getFilteredResults();
  if (!recordsToExport || recordsToExport.length === 0) {
    toast('No results matching the filter to export.', 'warning');
    return;
  }

  const test = allTests.find(t => t.id === selectedTestId);
  const testTitle = test ? test.title.replace(/[^a-zA-Z0-9_-]/g, '_') : 'examination';

  const headers = ['Rank', 'Student 1', 'Student 2', 'Team Name', 'School Name', 'Class', 'Score', 'Total Marks', 'Percentage', 'Time Taken', 'Violations', 'Auto Submitted', 'Late', 'Submitted At'];
  
  const csvRows = [headers.join(',')];

  recordsToExport.forEach(r => {
    const total = r.total || 0;
    const score = r.score !== null ? r.score : 0;
    const pct = total > 0 ? ((score / total) * 100).toFixed(1) + '%' : '0%';
    const submittedTime = r.submitted_at ? `"${r.submitted_at}"` : '""';

    const row = [
      r.rank || 1,
      `"${(r.student1_name || r.student_name || '').replace(/"/g, '""')}"`,
      `"${(r.student2_name || '').replace(/"/g, '""')}"`,
      `"${(r.student_name || '').replace(/"/g, '""')}"`,
      `"${(r.school_name || '').replace(/"/g, '""')}"`,
      `"${(formatClassName(r.class_name || '')).replace(/"/g, '""')}"`,
      score,
      total,
      `"${pct}"`,
      `"${(r.time_taken_display || '').replace(/"/g, '""')}"`,
      r.violations,
      r.auto_submitted ? 'YES' : 'NO',
      r.late ? 'YES' : 'NO',
      submittedTime
    ];
    csvRows.push(row.join(','));
  });

  const csvString = csvRows.join('\n');
  const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `results_${testTitle}_${Date.now()}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  toast(`Exported ${recordsToExport.length} filtered results to CSV!`, 'success');
}
