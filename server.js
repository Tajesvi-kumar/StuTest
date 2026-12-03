/**
 * server.js - Fast Local Exam Server & Pre-Confirmed Auto-Auth Backend
 * Zero dependencies (uses Node.js built-in http, https, fs, path)
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;

// Load local config from .env.json if present (ignored by git for security)
let localConfig = {};
try {
  const envPath = path.join(__dirname, '.env.json');
  if (fs.existsSync(envPath)) {
    localConfig = JSON.parse(fs.readFileSync(envPath, 'utf8'));
  }
} catch (_) {}

const SUPABASE_HOST = process.env.SUPABASE_HOST || localConfig.SUPABASE_HOST || 'cwgstoqbgicowfdifmpi.supabase.co';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_KEY || localConfig.SERVICE_KEY || '';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.csv': 'text/csv; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

/**
 * Helper to call Supabase REST / Auth Admin API over HTTPS
 */
function callSupabase(apiPath, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const postData = body ? JSON.stringify(body) : '';
    const headers = {
      'apikey': SERVICE_KEY,
      'Authorization': 'Bearer ' + SERVICE_KEY,
      'Content-Type': 'application/json'
    };

    if (postData) {
      headers['Content-Length'] = Buffer.byteLength(postData);
    }

    const req = https.request({
      hostname: SUPABASE_HOST,
      path: apiPath,
      method: method,
      headers: headers
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = data ? JSON.parse(data) : {};
          resolve({ status: res.statusCode, data: json, raw: data });
        } catch (e) {
          resolve({ status: res.statusCode, data: null, raw: data });
        }
      });
    });

    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

/**
 * Handle API requests
 */
async function handleApi(req, res) {
  // 1. REGISTER NEW STUDENT (Single student name, class, and section)
  if (req.method === 'POST' && req.url === '/api/register') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', async () => {
      try {
        const { fullName, student1Name, className, section, email, password } = JSON.parse(bodyStr);
        if (!email || !password) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Email and password required' }));
        }

        const cleanEmail = email.trim().toLowerCase();
        const cleanName = (fullName || student1Name || cleanEmail.split('@')[0]).trim();
        const cleanClass = (className || '').trim();
        const cleanSection = (section || '').trim();

        // 1. Check if user already exists
        const listRes = await callSupabase('/auth/v1/admin/users?page=1&per_page=1000');
        const users = listRes.data && listRes.data.users ? listRes.data.users : [];
        const existing = users.find(u => u.email && u.email.toLowerCase() === cleanEmail);

        let userId = null;

        if (existing) {
          userId = existing.id;
          // Update password, metadata, and force confirm
          await callSupabase('/auth/v1/admin/users/' + userId, 'PUT', {
            password: password,
            email_confirm: true,
            user_metadata: {
              full_name: cleanName,
              class_name: cleanClass,
              section: cleanSection
            }
          });
        } else {
          // Create new user with email_confirm: true
          const createRes = await callSupabase('/auth/v1/admin/users', 'POST', {
            email: cleanEmail,
            password: password,
            email_confirm: true,
            user_metadata: {
              full_name: cleanName,
              class_name: cleanClass,
              section: cleanSection
            }
          });

          if (createRes.status >= 400) {
            throw new Error((createRes.data && createRes.data.message) || 'Failed to create user in Supabase');
          }
          userId = createRes.data.id;
        }

        // 2. Ensure profile exists in public.profiles
        const profilePayload = {
          id: userId,
          full_name: cleanName,
          role: 'student'
        };
        if (cleanClass) profilePayload.class_name = cleanClass;
        if (cleanSection) profilePayload.section = cleanSection;

        const profRes = await callSupabase('/rest/v1/profiles', 'POST', profilePayload);
        if (profRes.status >= 400) {
          // Fallback if custom columns not added to profiles table yet
          await callSupabase('/rest/v1/profiles', 'POST', {
            id: userId,
            full_name: cleanName,
            role: 'student'
          }).catch(() => {});
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          message: 'User registered and pre-confirmed!',
          user: {
            id: userId,
            email: cleanEmail,
            full_name: cleanName,
            class_name: cleanClass,
            section: cleanSection
          }
        }));
      } catch (err) {
        console.error('Register API error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Internal server error' }));
      }
    });
    return;
  }

  // 2. UPDATE STUDENT PROFILE (Full Name, Class, Section)
  if (req.method === 'POST' && req.url === '/api/update-profile') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', async () => {
      try {
        const { userId, className, section, fullName } = JSON.parse(bodyStr);
        if (!userId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'userId required' }));
        }

        // 1. Fetch existing user metadata to preserve
        const getUserRes = await callSupabase('/auth/v1/admin/users/' + userId);
        const existingMeta = (getUserRes.data && getUserRes.data.user_metadata) || {};

        const cleanName = (fullName || existingMeta.full_name || '').trim();
        const cleanClass = (className || existingMeta.class_name || '').trim();
        const cleanSection = (section || existingMeta.section || '').trim();

        const updatedMeta = {
          ...existingMeta,
          full_name: cleanName || existingMeta.full_name || '',
          class_name: cleanClass || existingMeta.class_name || '',
          section: cleanSection || existingMeta.section || ''
        };

        // 2. Update Auth user_metadata
        await callSupabase('/auth/v1/admin/users/' + userId, 'PUT', {
          user_metadata: updatedMeta
        });

        // 3. Update public.profiles if possible
        const patchData = {};
        if (cleanName) patchData.full_name = cleanName;
        if (cleanClass) patchData.class_name = cleanClass;
        if (cleanSection) patchData.section = cleanSection;

        if (Object.keys(patchData).length > 0) {
          const patchRes = await callSupabase('/rest/v1/profiles?id=eq.' + userId, 'PATCH', patchData);
          if (patchRes.status >= 400 && cleanName) {
            await callSupabase('/rest/v1/profiles?id=eq.' + userId, 'PATCH', { full_name: cleanName }).catch(() => {});
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, user_metadata: updatedMeta }));
      } catch (err) {
        console.error('Update profile error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Internal server error' }));
      }
    });
    return;
  }

  // 3. GET ALL STUDENTS (For Teacher Dashboard Results)
  if (req.method === 'GET' && req.url === '/api/students') {
    try {
      const listRes = await callSupabase('/auth/v1/admin/users?page=1&per_page=1000');
      const users = (listRes.data && listRes.data.users) || [];
      const students = users.map(u => {
        const meta = u.user_metadata || {};
        return {
          id: u.id,
          email: u.email,
          full_name: meta.full_name || meta.student1_name || u.email.split('@')[0],
          class_name: meta.class_name || '',
          section: meta.section || ''
        };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ students }));
    } catch (err) {
      console.error('Fetch students error:', err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 4. AUTO-CONFIRM USER
  if (req.method === 'POST' && req.url === '/api/auto-confirm') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', async () => {
      try {
        const { email } = JSON.parse(bodyStr);
        if (!email) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Email required' }));
        }

        const cleanEmail = email.trim().toLowerCase();
        const listRes = await callSupabase('/auth/v1/admin/users?page=1&per_page=1000');
        const users = listRes.data && listRes.data.users ? listRes.data.users : [];
        const target = users.find(u => u.email && u.email.toLowerCase() === cleanEmail);

        if (target) {
          await callSupabase('/auth/v1/admin/users/' + target.id, 'PUT', { email_confirm: true });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, message: 'Email confirmed for ' + cleanEmail }));
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'User not found' }));
        }
      } catch (err) {
        console.error('Auto-confirm API error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Internal server error' }));
      }
    });
    return;
  }

  // 5. GET / POST / DELETE CLASSES
  const classesFile = path.join(__dirname, 'classes.json');
  function readClassesFile() {
    try {
      if (fs.existsSync(classesFile)) {
        return JSON.parse(fs.readFileSync(classesFile, 'utf8'));
      }
    } catch (_) {}
    return [
      'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5',
      'Class 6', 'Class 7', 'Class 8', 'Class 9', 'Class 10'
    ];
  }

  if (req.method === 'GET' && req.url === '/api/classes') {
    const list = readClassesFile();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(list));
  }

  if (req.method === 'POST' && req.url === '/api/classes') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', () => {
      try {
        const { name } = JSON.parse(bodyStr);
        let list = readClassesFile();
        let cleanName = (name || '').trim();
        const numMatch = cleanName.match(/^(?:class\s*)?(\d+)(?:st|nd|rd|th)?$/i);
        if (numMatch) cleanName = 'Class ' + numMatch[1];
        if (cleanName && !list.includes(cleanName)) {
          list.push(cleanName);
          fs.writeFileSync(classesFile, JSON.stringify(list, null, 2), 'utf8');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(list));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (req.method === 'DELETE' && req.url === '/api/classes') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', () => {
      try {
        const { name } = JSON.parse(bodyStr);
        let list = readClassesFile();
        let cleanName = (name || '').trim();
        const numMatch = cleanName.match(/^(?:class\s*)?(\d+)(?:st|nd|rd|th)?$/i);
        if (numMatch) cleanName = 'Class ' + numMatch[1];
        list = list.filter(c => c.toLowerCase() !== cleanName.toLowerCase());
        fs.writeFileSync(classesFile, JSON.stringify(list, null, 2), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(list));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // 6. GET / POST / DELETE SECTIONS
  const sectionsFile = path.join(__dirname, 'sections.json');
  function normalizeSectionName(input) {
    let str = (input || '').trim();
    if (!str) return '';
    const m = str.match(/^(?:section|sec)\s*[-:]?\s*(.+)$/i);
    if (m) str = m[1].trim();
    if (str.length === 1) return str.toUpperCase();
    return str;
  }

  function readSectionsFile() {
    try {
      if (fs.existsSync(sectionsFile)) {
        return JSON.parse(fs.readFileSync(sectionsFile, 'utf8'));
      }
    } catch (_) {}
    return ['A', 'B', 'C', 'D'];
  }

  if (req.method === 'GET' && req.url === '/api/sections') {
    const list = readSectionsFile();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(list));
  }

  if (req.method === 'POST' && req.url === '/api/sections') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', () => {
      try {
        const { name } = JSON.parse(bodyStr);
        let list = readSectionsFile();
        let cleanName = normalizeSectionName(name);
        if (cleanName && !list.some(s => s.toLowerCase() === cleanName.toLowerCase())) {
          list.push(cleanName);
          list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
          fs.writeFileSync(sectionsFile, JSON.stringify(list, null, 2), 'utf8');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(list));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (req.method === 'DELETE' && req.url === '/api/sections') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', () => {
      try {
        const { name } = JSON.parse(bodyStr);
        let list = readSectionsFile();
        let cleanName = normalizeSectionName(name);
        list = list.filter(s => normalizeSectionName(s).toLowerCase() !== cleanName.toLowerCase());
        fs.writeFileSync(sectionsFile, JSON.stringify(list, null, 2), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(list));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // 7. SAVE PROGRESS (Answers & Violations during ongoing exam)
  if (req.method === 'POST' && req.url === '/api/save-progress') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', async () => {
      try {
        const { testId, userId, answers, violations } = JSON.parse(bodyStr);
        if (!testId || !userId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'testId and userId required' }));
        }

        const patchPayload = {};
        if (answers !== undefined) patchPayload.answers = answers;
        if (violations !== undefined) patchPayload.violations = violations;

        if (Object.keys(patchPayload).length > 0) {
          await callSupabase(`/rest/v1/attempts?test_id=eq.${testId}&user_id=eq.${userId}&submitted_at=is.null`, 'PATCH', patchPayload);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (err) {
        console.error('Save progress error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 8. ABANDON / AUTO-SUBMIT TEST (When tab is closed or student leaves)
  if (req.method === 'POST' && req.url === '/api/abandon-test') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', async () => {
      try {
        const { testId, userId, answers, violations, auto } = JSON.parse(bodyStr);
        if (!testId || !userId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'testId and userId required' }));
        }

        // Fetch current attempt
        const attRes = await callSupabase(`/rest/v1/attempts?test_id=eq.${testId}&user_id=eq.${userId}&select=*`);
        const attempts = (attRes.data && Array.isArray(attRes.data)) ? attRes.data : [];
        if (attempts.length === 0) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Attempt not found' }));
        }

        const attempt = attempts[0];
        if (attempt.submitted_at) {
          // Already submitted
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: true, message: 'Already submitted', score: attempt.score, total: attempt.total }));
        }

        const finalAnswers = answers || attempt.answers || {};
        const finalViolations = violations !== undefined ? violations : (attempt.violations || 0);

        // Grade attempt: fetch questions and keys
        const qRes = await callSupabase(`/rest/v1/questions?test_id=eq.${testId}&select=id,marks`);
        const questions = (qRes.data && Array.isArray(qRes.data)) ? qRes.data : [];

        const kRes = await callSupabase(`/rest/v1/answer_keys?select=question_id,correct_index`);
        const keys = (kRes.data && Array.isArray(kRes.data)) ? kRes.data : [];
        const keyMap = {};
        keys.forEach(k => { keyMap[k.question_id] = k.correct_index; });

        let earnedScore = 0;
        let totalMarks = 0;

        questions.forEach(q => {
          const m = q.marks || 1;
          totalMarks += m;
          const chosen = finalAnswers[q.id];
          if (chosen !== undefined && chosen !== null && Number(chosen) === keyMap[q.id]) {
            earnedScore += m;
          }
        });

        // Update attempt with final submitted state
        const patchData = {
          submitted_at: new Date().toISOString(),
          score: earnedScore,
          total: totalMarks,
          violations: Math.max(0, finalViolations),
          auto_submitted: true,
          answers: finalAnswers
        };

        await callSupabase(`/rest/v1/attempts?id=eq.${attempt.id}`, 'PATCH', patchData);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          auto_submitted: true,
          score: earnedScore,
          total: totalMarks
        }));
      } catch (err) {
        console.error('Abandon test error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // Route not found
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not Found' }));
}

/**
 * Static File Server Handler
 */
const server = http.createServer(async (req, res) => {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, apikey');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  // Handle Backend API
  if (req.url.startsWith('/api/')) {
    return handleApi(req, res);
  }

  // Handle Static Files
  let reqPath = req.url.split('?')[0];
  if (reqPath === '/') reqPath = '/index.html';

  const safePath = path.normalize(reqPath).replace(/^(\.\.[\/\\])+/, '');
  const filePath = path.join(__dirname, safePath);

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found: ' + reqPath);
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(`Exam API running on port ${PORT}`);
  if (!SERVICE_KEY) {
    console.log('WARNING: SUPABASE_SERVICE_ROLE_KEY is missing. /api routes will fail.');
  }
  console.log(`====================================================`);
});
