/**
 * shared.js - Shared utilities and Supabase initialization
 */

// Verify config before initialization
const isConfigured = typeof SUPABASE_URL === 'string' && 
                     typeof SUPABASE_ANON_KEY === 'string' &&
                     SUPABASE_URL.indexOf('YOUR_PROJECT_ID') === -1 &&
                     SUPABASE_ANON_KEY.indexOf('YOUR_SUPABASE_ANON_KEY') === -1;

let sbClient = null;

if (typeof window !== 'undefined' && typeof window.supabase !== 'undefined' && isConfigured) {
  try {
    sbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true
      }
    });
  } catch (err) {
    console.error('Supabase init failed:', err);
  }
}

/**
 * Prefix API paths with Render URL when API_BASE_URL is set in config.js.
 * Locally, empty base keeps fetch('/api/...') on the same origin.
 */
function apiUrl(path) {
  const base = (typeof API_BASE_URL === 'string' ? API_BASE_URL : '').replace(/\/$/, '');
  const p = path.charAt(0) === '/' ? path : '/' + path;
  return base + p;
}

/**
 * Returns supabase client or shows helpful toast if not configured
 */
function getSupabase() {
  if (!sbClient) {
    toast('Supabase config missing! Please configure SUPABASE_URL and SUPABASE_ANON_KEY in config.js', 'error', 8000);
    return null;
  }
  return sbClient;
}

/**
 * XSS prevention helper: escape unsafe HTML strings
 */
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Toast notification system
 */
function toast(message, type = 'info', duration = 3500) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toastEl = document.createElement('div');
  toastEl.className = `toast toast-${type}`;
  
  const icon = type === 'success' ? '✓' :
               type === 'error' ? '✕' :
               type === 'warning' ? '⚠' : 'ℹ';

  toastEl.innerHTML = `<span class="toast-icon">${icon}</span><span class="toast-text">${escapeHtml(message)}</span>`;
  container.appendChild(toastEl);

  setTimeout(() => {
    toastEl.classList.add('toast-fade-out');
    toastEl.addEventListener('animationend', () => toastEl.remove());
  }, duration);
}

/**
 * Fetch current authenticated user session
 */
async function getCurrentUser() {
  const sb = getSupabase();
  if (!sb) return null;
  const { data: { session } } = await sb.auth.getSession();
  return session ? session.user : null;
}

/**
 * Fetch user profile from public.profiles
 */
async function getProfile(userId) {
  const sb = getSupabase();
  if (!sb || !userId) return null;
  const { data, error } = await sb
    .from('profiles')
    .select('id, full_name, role, created_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    console.error('Profile fetch error:', error);
    return null;
  }
  return data;
}

/**
 * Sign out helper
 */
async function logoutUser() {
  const sb = getSupabase();
  if (sb) {
    await sb.auth.signOut();
  }
  window.location.href = 'index.html';
}

/**
 * Format remaining seconds into MM:SS or HH:MM:SS
 */
function formatTimeRemaining(totalSeconds) {
  if (totalSeconds <= 0) return '00:00';
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = Math.floor(totalSeconds % 60);

  const pad = (n) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

/**
 * Format ISO datetime string nicely
 */
function formatDateTime(isoStr) {
  if (!isoStr) return '-';
  try {
    const d = new Date(isoStr);
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    });
  } catch (e) {
    return isoStr;
  }
}

/**
 * Robust CSV parser that handles quotes, escaped quotes (""), and commas
 */
function parseCSV(text) {
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let insideQuote = false;

  const cleanText = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    const nextChar = cleanText[i + 1];

    if (insideQuote) {
      if (char === '"') {
        if (nextChar === '"') {
          // Escaped quote: "" -> "
          currentField += '"';
          i++;
        } else {
          // Closing quote
          insideQuote = false;
        }
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        insideQuote = true;
      } else if (char === ',') {
        currentRow.push(currentField.trim());
        currentField = '';
      } else if (char === '\n') {
        currentRow.push(currentField.trim());
        if (currentRow.some(f => f.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else {
        currentField += char;
      }
    }
  }

  // Push last field & row if not empty
  currentRow.push(currentField.trim());
  if (currentRow.some(f => f.length > 0)) {
    rows.push(currentRow);
  }

  return rows;
}

/**
 * ========================================================
 * DYNAMIC CLASS & COURSE MANAGEMENT UTILITIES
 * ========================================================
 */

const DEFAULT_PORTAL_CLASSES = [
  'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5',
  'Class 6', 'Class 7', 'Class 8', 'Class 9', 'Class 10'
];

/**
 * Cleanly format class name:
 * '11' -> 'Class 11'
 * 'class 11' -> 'Class 11'
 * '11th' -> 'Class 11'
 * 'BCA' -> 'BCA'
 */
function formatClassName(input) {
  let str = (input || '').trim();
  if (!str) return '';
  const numMatch = str.match(/^(?:class\s*)?(\d+)(?:st|nd|rd|th)?$/i);
  if (numMatch) {
    return 'Class ' + numMatch[1];
  }
  return str;
}

/**
 * Intelligent class matcher:
 * '11' matches 'Class 11', '11th', '11'
 * 'Class 1' does NOT match 'Class 11'
 * 'BCA' matches 'bca'
 */
function isClassMatch(studentClass, targetClass) {
  if (!targetClass || targetClass === 'ALL') return true;
  if (!studentClass) return false;
  const s = String(studentClass).trim().toLowerCase();
  const t = String(targetClass).trim().toLowerCase();
  if (s === t) return true;

  const sNum = s.match(/^(?:class\s*)?(\d+)(?:st|nd|rd|th)?$/i);
  const tNum = t.match(/^(?:class\s*)?(\d+)(?:st|nd|rd|th)?$/i);
  if (sNum && tNum) {
    return sNum[1] === tNum[1];
  }

  return s === t;
}

/**
 * Get cached custom classes from localStorage
 */
function getCachedClasses() {
  try {
    const raw = localStorage.getItem('stutest_portal_classes');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {}
  const removed = getRemovedClasses().map(r => r.toLowerCase());
  return DEFAULT_PORTAL_CLASSES.filter(c => !removed.includes(c.toLowerCase()));
}

/**
 * Save cached classes to localStorage
 */
function setCachedClasses(classesList) {
  try {
    localStorage.setItem('stutest_portal_classes', JSON.stringify(classesList));
  } catch (e) {}
}

/**
 * Removed classes tracking
 */
function getRemovedClasses() {
  try {
    const raw = localStorage.getItem('stutest_removed_classes');
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return [];
}

function setRemovedClasses(list) {
  try {
    localStorage.setItem('stutest_removed_classes', JSON.stringify(list));
  } catch (_) {}
}

/**
 * Fetch all classes across Supabase, Local Node Server, and Tests table
 */
async function fetchGlobalClasses() {
  const removed = getRemovedClasses().map(r => r.toLowerCase());
  const classSet = new Set(DEFAULT_PORTAL_CLASSES.filter(c => !removed.includes(c.toLowerCase())));

  // 1. Load from localStorage cache first
  const cached = getCachedClasses();
  cached.forEach(c => {
    const f = formatClassName(c);
    if (f && !removed.includes(f.toLowerCase())) classSet.add(f);
  });

  // 2. Try fetching from Node backend API /api/classes if running
  try {
    const res = await fetch(apiUrl('/api/classes'));
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        data.forEach(c => {
          const f = formatClassName(c);
          if (f && !removed.includes(f.toLowerCase())) classSet.add(f);
        });
      }
    }
  } catch (_) {}

  // 3. Try fetching from Supabase public.classes table
  const sb = getSupabase();
  if (sb) {
    try {
      const { data, error } = await sb
        .from('classes')
        .select('name')
        .order('position', { ascending: true })
        .order('created_at', { ascending: true });

      if (!error && Array.isArray(data)) {
        data.forEach(row => {
          if (row && row.name) {
            const f = formatClassName(row.name);
            if (f && !removed.includes(f.toLowerCase())) classSet.add(f);
          }
        });
      }
    } catch (_) {}

    // 4. Also scan any custom target_class already assigned in tests
    try {
      const { data: testClasses } = await sb
        .from('tests')
        .select('target_class');

      if (testClasses && Array.isArray(testClasses)) {
        testClasses.forEach(t => {
          if (t && t.target_class && t.target_class !== 'ALL') {
            const f = formatClassName(t.target_class);
            if (f && !removed.includes(f.toLowerCase())) classSet.add(f);
          }
        });
      }
    } catch (_) {}
  }

  // Sort: Class 1 to Class 10 first, then numerical classes (Class 11, Class 12), then alphabetical (BCA, etc.)
  const result = Array.from(classSet).sort((a, b) => {
    const aMatch = a.match(/^Class\s+(\d+)$/i);
    const bMatch = b.match(/^Class\s+(\d+)$/i);
    if (aMatch && bMatch) {
      return parseInt(aMatch[1], 10) - parseInt(bMatch[1], 10);
    }
    if (aMatch) return -1;
    if (bMatch) return 1;
    return a.localeCompare(b);
  });

  setCachedClasses(result);
  return result;
}

/**
 * Add a new class/course globally
 */
async function addGlobalClass(name) {
  const cleanName = formatClassName(name);
  if (!cleanName) {
    throw new Error('Class or Course name cannot be empty');
  }

  // Un-remove if was previously removed
  let removed = getRemovedClasses();
  removed = removed.filter(r => !isClassMatch(r, cleanName));
  setRemovedClasses(removed);

  // Update localStorage cache immediately
  const current = getCachedClasses();
  if (!current.some(c => isClassMatch(c, cleanName))) {
    current.push(cleanName);
    setCachedClasses(current);
  }

  // Try saving to Node backend /api/classes
  try {
    await fetch(apiUrl('/api/classes'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanName })
    });
  } catch (_) {}

  // Try saving to Supabase public.classes table
  const sb = getSupabase();
  if (sb) {
    try {
      await sb
        .from('classes')
        .insert([{ name: cleanName }]);
    } catch (e) {
      console.warn('Could not insert into public.classes table (table might not exist yet):', e.message);
    }
  }

  return await fetchGlobalClasses();
}

/**
 * Remove any class globally (including default or custom)
 */
async function removeGlobalClass(name) {
  const cleanName = formatClassName(name);
  if (!cleanName) return getCachedClasses();

  // Add to removed classes tracking
  const removed = getRemovedClasses();
  if (!removed.some(r => isClassMatch(r, cleanName))) {
    removed.push(cleanName.toLowerCase());
    setRemovedClasses(removed);
  }

  // Update localStorage
  let current = getCachedClasses();
  current = current.filter(c => !isClassMatch(c, cleanName));
  setCachedClasses(current);

  // Try backend
  try {
    await fetch(apiUrl('/api/classes'), {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanName })
    });
  } catch (_) {}

  // Try Supabase
  const sb = getSupabase();
  if (sb) {
    try {
      await sb
        .from('classes')
        .delete()
        .ilike('name', cleanName);
    } catch (_) {}
  }

  return await fetchGlobalClasses();
}

/**
 * Reset classes list to default Class 1 to 10
 */
async function resetGlobalClassesToDefaults() {
  setRemovedClasses([]);
  setCachedClasses([...DEFAULT_PORTAL_CLASSES]);
  return await fetchGlobalClasses();
}

/**
 * Populate any <select> element with the latest classes list
 */
function populateClassSelect(selectEl, selectedValue = null, options = {}) {
  if (!selectEl) return;
  const {
    includeAll = false,
    allLabel = 'All Classes',
    allValue = 'ALL',
    promptLabel = '-- Select Class --',
    promptValue = ''
  } = options;

  const classes = getCachedClasses();
  const prevVal = selectedValue !== null && selectedValue !== undefined ? selectedValue : selectEl.value;

  selectEl.innerHTML = '';

  if (includeAll) {
    const optAll = document.createElement('option');
    optAll.value = allValue;
    optAll.textContent = allLabel;
    selectEl.appendChild(optAll);
  } else if (promptLabel) {
    const optPrompt = document.createElement('option');
    optPrompt.value = promptValue;
    optPrompt.textContent = promptLabel;
    selectEl.appendChild(optPrompt);
  }

  classes.forEach(c => {
    const opt = document.createElement('option');
    // Store canonical class value
    opt.value = c;
    opt.textContent = c;
    selectEl.appendChild(opt);
  });

  // Restore selection
  if (prevVal) {
    let matched = false;
    for (let i = 0; i < selectEl.options.length; i++) {
      const opt = selectEl.options[i];
      if (opt.value === prevVal || isClassMatch(opt.value, prevVal)) {
        selectEl.selectedIndex = i;
        matched = true;
        break;
      }
    }
    if (!matched && prevVal !== 'ALL' && prevVal !== '') {
      // If previous value was a custom class not in list yet, append it dynamically
      const customOpt = document.createElement('option');
      customOpt.value = prevVal;
      customOpt.textContent = formatClassName(prevVal);
      selectEl.appendChild(customOpt);
      selectEl.value = prevVal;
    }
  }
}

/**
 * ========================================================
 * DYNAMIC SECTION MANAGEMENT UTILITIES
 * ========================================================
 */

const DEFAULT_PORTAL_SECTIONS = ['A', 'B', 'C', 'D'];

/**
 * Cleanly normalize section value:
 * 'e' -> 'E', 'Section E' -> 'E', 'Sec B' -> 'B', 'Rose' -> 'Rose'
 */
function formatSectionValue(input) {
  let str = (input || '').trim();
  if (!str) return '';
  const match = str.match(/^(?:section|sec)\s*[-:]?\s*(.+)$/i);
  if (match) {
    str = match[1].trim();
  }
  if (str.length === 1) {
    return str.toUpperCase();
  }
  return str;
}

/**
 * Display label for section dropdowns: 'A' -> 'Section A', 'Rose' -> 'Section Rose'
 */
function formatSectionLabel(input) {
  const val = formatSectionValue(input);
  if (!val) return '';
  if (/^(?:section|sec)\b/i.test(val)) return val;
  return 'Section ' + val;
}

/**
 * Flexible section matcher ('A' matches 'Section A', 'Sec A', 'a')
 */
function isSectionMatch(studentSec, targetSec) {
  if (!targetSec || targetSec === 'ALL') return true;
  if (!studentSec) return false;
  return formatSectionValue(studentSec).toLowerCase() === formatSectionValue(targetSec).toLowerCase();
}

/**
 * Get cached sections from localStorage
 */
function getCachedSections() {
  try {
    const raw = localStorage.getItem('stutest_portal_sections');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {}
  const removed = getRemovedSections().map(r => formatSectionValue(r).toLowerCase());
  return DEFAULT_PORTAL_SECTIONS.filter(s => !removed.includes(s.toLowerCase()));
}

/**
 * Save cached sections to localStorage
 */
function setCachedSections(sectionsList) {
  try {
    localStorage.setItem('stutest_portal_sections', JSON.stringify(sectionsList));
  } catch (e) {}
}

/**
 * Removed sections tracking
 */
function getRemovedSections() {
  try {
    const raw = localStorage.getItem('stutest_removed_sections');
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return [];
}

function setRemovedSections(list) {
  try {
    localStorage.setItem('stutest_removed_sections', JSON.stringify(list));
  } catch (_) {}
}

/**
 * Fetch all sections across local cache, Node server API, and Supabase
 */
async function fetchGlobalSections() {
  const removed = getRemovedSections().map(r => formatSectionValue(r).toLowerCase());
  const sectionMap = new Map();

  const addSec = (raw) => {
    const val = formatSectionValue(raw);
    if (!val) return;
    const key = val.toLowerCase();
    if (!removed.includes(key) && !sectionMap.has(key)) {
      sectionMap.set(key, val);
    }
  };

  DEFAULT_PORTAL_SECTIONS.forEach(addSec);

  // 1. Load cached
  getCachedSections().forEach(addSec);

  // 2. Try Node backend API /api/sections
  try {
    const res = await fetch(apiUrl('/api/sections'));
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        data.forEach(addSec);
      }
    }
  } catch (_) {}

  // 3. Try Supabase public.sections table & profiles table
  const sb = getSupabase();
  if (sb) {
    try {
      const { data, error } = await sb
        .from('sections')
        .select('name')
        .order('position', { ascending: true })
        .order('name', { ascending: true });

      if (!error && Array.isArray(data)) {
        data.forEach(row => { if (row && row.name) addSec(row.name); });
      }
    } catch (_) {}

    try {
      const { data: profSecs } = await sb
        .from('profiles')
        .select('section');

      if (profSecs && Array.isArray(profSecs)) {
        profSecs.forEach(p => {
          if (p && p.section && p.section !== 'N/A') addSec(p.section);
        });
      }
    } catch (_) {}
  }

  const result = Array.from(sectionMap.values()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  setCachedSections(result);
  return result;
}

/**
 * Add a new section globally
 */
async function addGlobalSection(name) {
  const cleanVal = formatSectionValue(name);
  if (!cleanVal) {
    throw new Error('Section name cannot be empty');
  }

  // Un-remove if previously marked removed
  let removed = getRemovedSections();
  removed = removed.filter(r => !isSectionMatch(r, cleanVal));
  setRemovedSections(removed);

  // Update localStorage
  const current = getCachedSections();
  if (!current.some(s => isSectionMatch(s, cleanVal))) {
    current.push(cleanVal);
    current.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    setCachedSections(current);
  }

  // Save to Node backend
  try {
    await fetch(apiUrl('/api/sections'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanVal })
    });
  } catch (_) {}

  // Save to Supabase
  const sb = getSupabase();
  if (sb) {
    try {
      await sb
        .from('sections')
        .insert([{ name: cleanVal }]);
    } catch (e) {
      console.warn('Could not insert into public.sections table:', e.message);
    }
  }

  return await fetchGlobalSections();
}

/**
 * Remove any section globally
 */
async function removeGlobalSection(name) {
  const cleanVal = formatSectionValue(name);
  if (!cleanVal) return getCachedSections();

  // Add to removed sections tracking
  const removed = getRemovedSections();
  if (!removed.some(r => isSectionMatch(r, cleanVal))) {
    removed.push(cleanVal.toLowerCase());
    setRemovedSections(removed);
  }

  // Update localStorage
  let current = getCachedSections();
  current = current.filter(s => !isSectionMatch(s, cleanVal));
  setCachedSections(current);

  // Backend
  try {
    await fetch(apiUrl('/api/sections'), {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanVal })
    });
  } catch (_) {}

  // Supabase
  const sb = getSupabase();
  if (sb) {
    try {
      await sb
        .from('sections')
        .delete()
        .ilike('name', cleanVal);
    } catch (_) {}
  }

  return await fetchGlobalSections();
}

/**
 * Reset sections list to default (A, B, C, D)
 */
async function resetGlobalSectionsToDefaults() {
  setRemovedSections([]);
  setCachedSections([...DEFAULT_PORTAL_SECTIONS]);
  return await fetchGlobalSections();
}

/**
 * Populate any <select> element with sections
 */
function populateSectionSelect(selectEl, selectedValue = null, options = {}) {
  if (!selectEl) return;
  const {
    includeAll = false,
    allLabel = 'All Sections',
    allValue = 'ALL',
    promptLabel = '-- Select Section --',
    promptValue = '',
    shortLabel = false
  } = options;

  const sections = getCachedSections();
  const prevVal = selectedValue !== null && selectedValue !== undefined ? selectedValue : selectEl.value;

  selectEl.innerHTML = '';

  if (includeAll) {
    const optAll = document.createElement('option');
    optAll.value = allValue;
    optAll.textContent = allLabel;
    selectEl.appendChild(optAll);
  } else if (promptLabel) {
    const optPrompt = document.createElement('option');
    optPrompt.value = promptValue;
    optPrompt.textContent = promptLabel;
    selectEl.appendChild(optPrompt);
  }

  sections.forEach(s => {
    const opt = document.createElement('option');
    opt.value = s;
    opt.textContent = shortLabel ? `Sec ${s}` : formatSectionLabel(s);
    selectEl.appendChild(opt);
  });

  // Restore selection
  if (prevVal) {
    let matched = false;
    for (let i = 0; i < selectEl.options.length; i++) {
      const opt = selectEl.options[i];
      if (opt.value === prevVal || (prevVal !== 'ALL' && isSectionMatch(opt.value, prevVal))) {
        selectEl.selectedIndex = i;
        matched = true;
        break;
      }
    }
    if (!matched && prevVal !== 'ALL' && prevVal !== '') {
      const customOpt = document.createElement('option');
      customOpt.value = formatSectionValue(prevVal);
      customOpt.textContent = shortLabel ? `Sec ${formatSectionValue(prevVal)}` : formatSectionLabel(prevVal);
      selectEl.appendChild(customOpt);
      selectEl.value = customOpt.value;
    }
  }
}

/**
 * ========================================================
 * WINNER LEADERBOARD & TIME TAKEN RANKING UTILITIES
 * ========================================================
 */

/**
 * Calculate test duration in seconds from started_at and submitted_at
 */
function calculateDurationSeconds(startedAt, submittedAt) {
  if (!startedAt || !submittedAt) return 0;
  try {
    const start = new Date(startedAt).getTime();
    const end = new Date(submittedAt).getTime();
    if (isNaN(start) || isNaN(end) || end < start) return 0;
    return Math.max(0, Math.round((end - start) / 1000));
  } catch (_) {
    return 0;
  }
}

/**
 * Format duration in human-readable format: "14m 20s" or "45s"
 */
function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return '0s';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  if (hrs > 0) {
    return `${hrs}h ${mins}m ${secs}s`;
  }
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

/**
 * Sort results list for winner determination:
 * 1. Score (Highest first)
 * 2. Time Taken (Least time first)
 * 3. Violations (Least violations first)
 * 4. Submission time (Earlier first)
 * Also assigns rank (1, 2, 3...)
 */
function sortResultsForLeaderboard(resultsList) {
  if (!Array.isArray(resultsList)) return [];

  const enriched = resultsList.map(item => {
    const durationSec = calculateDurationSeconds(item.started_at, item.submitted_at);
    return {
      ...item,
      time_taken_seconds: durationSec,
      time_taken_display: formatDuration(durationSec)
    };
  });

  enriched.sort((a, b) => {
    // 1. Highest Score First
    const scoreA = Number(a.score) || 0;
    const scoreB = Number(b.score) || 0;
    if (scoreB !== scoreA) {
      return scoreB - scoreA;
    }

    // 2. Fastest Time Taken First (least seconds)
    // If one took 0s (missing timestamp), treat as non-zero or compare valid ones
    const timeA = a.time_taken_seconds || 999999;
    const timeB = b.time_taken_seconds || 999999;
    if (timeA !== timeB) {
      return timeA - timeB;
    }

    // 3. Lowest Violations First
    const violA = Number(a.violations) || 0;
    const violB = Number(b.violations) || 0;
    if (violA !== violB) {
      return violA - violB;
    }

    // 4. Submitted Earlier First
    const dateA = a.submitted_at ? new Date(a.submitted_at).getTime() : 9999999999999;
    const dateB = b.submitted_at ? new Date(b.submitted_at).getTime() : 9999999999999;
    return dateA - dateB;
  });

  // Assign ranks
  return enriched.map((item, idx) => ({
    ...item,
    rank: idx + 1
  }));
}


