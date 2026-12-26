const express = require('express'), cors = require('cors'), multer = require('multer');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const cfg = require('./config');

const { SUPABASE_URL, SUPABASE_SERVICE_KEY, JWT_SECRET, ROLL_NO, FRONTEND_URL, PORT = 3000 } = process.env;
if (!JWT_SECRET) throw new Error('JWT_SECRET is missing');
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
const store = db.storage.from('vault');
const app = express();
app.use(cors({ origin: FRONTEND_URL || '*' }), express.json());
// Files stay in memory only for the length of one request, never on disk.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

const fail = (status, message) => Object.assign(new Error(message), { status });
const run = async (query) => { const { data, error } = await query; if (error) throw error; return data; };
const mb = (n) => `${(n / 1048576).toFixed(2)} MB (${n} bytes)`;
const log = (tenant_id, user_email, action, file_name) => run(db.from('logs').insert({ tenant_id, user_email, action, file_name }));

function auth(req, res, next) {
  try { req.user = jwt.verify((req.headers.authorization || '').slice(7), JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Please log in.' }); }
}
const owner = (req) => { if (req.user.role !== 'owner') throw fail(403, 'Only the owner can do this.'); };

// Every lookup filters by the tenant in the signed token, so a changed ID returns 404.
async function ownFile(req) {
  const { data } = await db.from('files').select('*, versions(*)').eq('id', req.params.id).eq('tenant_id', req.user.tenant).maybeSingle();
  if (!data) throw fail(404, 'File not found.');
  data.versions.sort((a, b) => b.number - a.number);
  return data;
}
async function removeUnused(paths) {
  for (const path of new Set(paths)) {
    const rows = await run(db.from('versions').select('id').eq('path', path).limit(1));
    if (!rows.length) await store.remove([path]);
  }
}
async function addVersion(tenant, name, v) {
  const { data, error } = await db.rpc('add_version', { p_tenant: tenant, p_name: name, p_size: v.size, p_hash: v.hash,
    p_path: v.path, p_mime: v.mime, p_quota: cfg.QUOTA_BYTES, p_keep: cfg.VERSIONS_KEPT });
  if (error?.message.startsWith('QUOTA:')) {
    const used = Number(error.message.slice(6));
    throw fail(413, `Quota exceeded. File: ${mb(v.size)}. Used: ${mb(used)}. Remaining: ${mb(cfg.QUOTA_BYTES - used)}. Quota: ${mb(cfg.QUOTA_BYTES)}.`);
  }
  if (error) throw error;
  await removeUnused(data.removed);
  return data;
}
async function send(res, v, name, inline) {
  const blob = await run(store.download(v.path));
  res.set({ 'Content-Type': v.mime, 'Cache-Control': 'no-store',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}` });
  res.send(Buffer.from(await blob.arrayBuffer()));
}

app.get('/health', (req, res) => res.json({ roll_no: ROLL_NO, problem: 3, commit: (process.env.RENDER_GIT_COMMIT || 'local').slice(0, 7) }));

app.post('/api/signup', async (req, res) => {
  const { email, password, tenantName, inviteCode } = req.body;
  if (!email || !password || password.length < 8) throw fail(400, 'Enter an email and a password of 8 or more characters.');
  const mail = email.trim().toLowerCase();
  if ((await run(db.from('users').select('id').eq('email', mail))).length) throw fail(409, 'That email is already registered.');
  let tenant, role = 'member';
  if (inviteCode) {
    tenant = (await run(db.from('tenants').select().eq('invite_code', inviteCode.trim())))[0];
    if (!tenant) throw fail(400, 'Invite code not found.');
  } else {
    if (!tenantName?.trim()) throw fail(400, 'Enter a club name or an invite code.');
    const { data, error } = await db.from('tenants').insert({ name: tenantName.trim(), invite_code: crypto.randomBytes(6).toString('hex') }).select().single();
    if (error) throw fail(409, 'That club name is taken.');
    tenant = data; role = 'owner';
  }
  await run(db.from('users').insert({ email: mail, password_hash: await bcrypt.hash(password, 10), tenant_id: tenant.id, role }));
  res.status(201).json({ message: 'Account created. Log in now.' });
});
app.post('/api/login', async (req, res) => {
  const u = (await run(db.from('users').select().eq('email', String(req.body.email).trim().toLowerCase())))[0];
  if (!u || !(await bcrypt.compare(String(req.body.password), u.password_hash))) throw fail(401, 'Wrong email or password.');
  res.json({ token: jwt.sign({ email: u.email, tenant: u.tenant_id, role: u.role }, JWT_SECRET, { expiresIn: '8h' }) });
});
app.get('/api/me', auth, async (req, res) => {
  const t = await run(db.from('tenants').select().eq('id', req.user.tenant).single());
  res.json({ ...req.user, name: t.name, inviteCode: req.user.role === 'owner' ? t.invite_code : null });
});

app.post('/api/files', auth, upload.single('file'), async (req, res) => {
  if (!req.file) throw fail(400, 'Choose a file.');
  const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const ext = name.split('.').pop().toLowerCase();
  const type = cfg.TYPES[ext === 'jpeg' ? 'jpg' : ext];
  const buf = req.file.buffer;
  if (!type || !buf.toString('hex', 0, 4).startsWith(type[1])) throw fail(415, 'Only real PDF, PNG, JPG and DOCX files are allowed.');
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const v = { size: buf.length, hash, path: `${req.user.tenant}/${hash}`, mime: type[0] };
  await run(store.upload(v.path, buf, { contentType: v.mime, upsert: true }));
  try {
    const out = await addVersion(req.user.tenant, name, v);
    await log(req.user.tenant, req.user.email, 'upload', name);
    res.status(201).json({ id: out.file_id, version: out.version });
  } catch (e) { await removeUnused([v.path]); throw e; }
});
app.get('/api/files', auth, async (req, res) => {
  const files = await run(db.from('files').select('id,name,versions(id,number,size,created_at)').eq('tenant_id', req.user.tenant).order('name'));
  files.forEach((f) => f.versions.sort((a, b) => b.number - a.number));
  res.json(files);
});
app.get('/api/files/:id/download', auth, async (req, res) => {
  const f = await ownFile(req);
  const v = req.query.version ? f.versions.find((x) => x.number === Number(req.query.version)) : f.versions[0];
  if (!v) throw fail(404, 'Version not found.');
  await log(req.user.tenant, req.user.email, req.query.preview ? 'preview' : 'download', f.name);
  await send(res, v, f.name, req.query.preview);
});
app.post('/api/files/:id/restore/:number', auth, async (req, res) => {
  const f = await ownFile(req);
  const v = f.versions.find((x) => x.number === Number(req.params.number));
  if (!v) throw fail(404, 'Version not found.');
  await addVersion(req.user.tenant, f.name, v);
  await log(req.user.tenant, req.user.email, 'restore', f.name);
  res.json({ message: 'Restored.' });
});
app.delete('/api/files/:id', auth, async (req, res) => {
  owner(req);
  const f = await ownFile(req);
  await run(db.from('files').delete().eq('id', f.id));
  await removeUnused(f.versions.map((v) => v.path));
  await log(req.user.tenant, req.user.email, 'delete', f.name);
  res.json({ message: 'Deleted.' });
});
app.post('/api/files/:id/share', auth, async (req, res) => {
  const f = await ownFile(req);
  const token = crypto.randomBytes(24).toString('hex');
  const expires_at = new Date(Date.now() + cfg.SHARE_MINUTES * 60000).toISOString();
  await run(db.from('shares').insert({ token, version_id: f.versions[0].id, tenant_id: req.user.tenant, created_by: req.user.email, expires_at }));
  await log(req.user.tenant, req.user.email, 'share', f.name);
  res.status(201).json({ url: `${req.protocol}://${req.get('host')}/s/${token}`.replace('http://', req.hostname === 'localhost' ? 'http://' : 'https://'), expires_at });
});
app.get('/s/:token', async (req, res) => {
  const s = (await run(db.from('shares').select('*, versions(*, files(name))').eq('token', req.params.token)))[0];
  if (!s) throw fail(404, 'This link does not exist or the file was removed.');
  if (Date.parse(s.expires_at) <= Date.now()) throw fail(410, 'This share link has expired. Ask for a new one.');
  const name = s.versions.files.name;
  await log(s.tenant_id, `link from ${s.created_by}`, 'download', name);
  await send(res, s.versions, name);
});
app.get('/api/tenants/:id/usage', auth, async (req, res) => {
  if (req.params.id !== req.user.tenant) throw fail(403, 'You can only see your own club.');
  const used = await run(db.rpc('used_bytes', { p_tenant: req.user.tenant }));
  res.json({ used, remaining: Math.max(0, cfg.QUOTA_BYTES - used), quota: cfg.QUOTA_BYTES });
});
app.get('/api/logs', auth, async (req, res) =>
  res.json(await run(db.from('logs').select('user_email,action,file_name,at').eq('tenant_id', req.user.tenant).order('id', { ascending: false }).limit(100))));

app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `File is over 50 MB. The quota is ${mb(cfg.QUOTA_BYTES)}.` });
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error. Try again.' });
});
app.listen(PORT, () => console.log('CampusDrive on ' + PORT));
