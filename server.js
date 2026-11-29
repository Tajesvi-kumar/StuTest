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
  // 1. REGISTER NEW STUDENT
  if (req.method === 'POST' && req.url === '/api/register') {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', async () => {
      try {
        const { fullName, email, password, className, section } = JSON.parse(bodyStr);
        if (!email || !password) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Email and password required' }));
        }

        const cleanEmail = email.trim().toLowerCase();
        const cleanName = (fullName || cleanEmail.split('@')[0]).trim();
        const cleanClass = (className || '').trim();
        const cleanSection = (section || '').trim().toUpperCase();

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
          // Fallback if class_name / section column not added to profiles table yet
          await callSupabase('/rest/v1/profiles', 'POST', {
            id: userId,
            full_name: cleanName,
            role: 'student'
          }).catch(() => {});
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'User registered and pre-confirmed!' }));
      } catch (err) {
        console.error('Register API error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Internal server error' }));
      }
    });
    return;
  }

  // 2. UPDATE STUDENT PROFILE (Class, Section, Full Name)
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

        const cleanClass = (className || '').trim();
        const cleanSection = (section || '').trim().toUpperCase();

        // 1. Fetch existing user metadata to preserve
        const getUserRes = await callSupabase('/auth/v1/admin/users/' + userId);
        const existingMeta = (getUserRes.data && getUserRes.data.user_metadata) || {};

        const updatedMeta = {
          ...existingMeta,
          class_name: cleanClass || existingMeta.class_name || '',
          section: cleanSection || existingMeta.section || ''
        };
        if (fullName) updatedMeta.full_name = fullName.trim();

        // 2. Update Auth user_metadata
        await callSupabase('/auth/v1/admin/users/' + userId, 'PUT', {
          user_metadata: updatedMeta
        });

        // 3. Update public.profiles if possible
        const patchData = {};
        if (cleanClass) patchData.class_name = cleanClass;
        if (cleanSection) patchData.section = cleanSection;
        if (fullName) patchData.full_name = fullName.trim();

        if (Object.keys(patchData).length > 0) {
          await callSupabase('/rest/v1/profiles?id=eq.' + userId, 'PATCH', patchData).catch(() => {});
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
      const students = users.map(u => ({
        id: u.id,
        email: u.email,
        full_name: (u.user_metadata && u.user_metadata.full_name) || u.email.split('@')[0],
        class_name: (u.user_metadata && u.user_metadata.class_name) || '',
        section: (u.user_metadata && u.user_metadata.section) || ''
      }));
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
