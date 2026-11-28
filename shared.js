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
