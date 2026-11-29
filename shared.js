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
  return [...DEFAULT_PORTAL_CLASSES];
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
 * Fetch all classes across Supabase, Local Node Server, and Tests table
 */
async function fetchGlobalClasses() {
  const classSet = new Set(DEFAULT_PORTAL_CLASSES);

  // 1. Load from localStorage cache first
  const cached = getCachedClasses();
  cached.forEach(c => {
    const f = formatClassName(c);
    if (f) classSet.add(f);
  });

  // 2. Try fetching from Node backend API /api/classes if running
  try {
    const res = await fetch(apiUrl('/api/classes'));
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        data.forEach(c => {
          const f = formatClassName(c);
          if (f) classSet.add(f);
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
            if (f) classSet.add(f);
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
            if (f) classSet.add(f);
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
 * Remove a custom class globally
 */
async function removeGlobalClass(name) {
  const cleanName = formatClassName(name);
  if (DEFAULT_PORTAL_CLASSES.some(c => isClassMatch(c, cleanName))) {
    throw new Error('Default classes (Class 1 to 10) cannot be removed');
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

