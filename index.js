/**
 * Airner Sheet Bridge — writes to Google Sheets using service account
 * Deployed as a separate Render service
 */
const http = require('http');
const crypto = require('crypto');

const SECRET = process.env.BRIDGE_SECRET || 'airner_bridge_secret_2026';
const SHEET_ID = process.env.SHEET_ID || '1inaRMstj81yN9J3MhTUzsu8R2GxlqwCNPOvgm_bKqbM';
const PORT = process.env.PORT || 4568;

let _token = null;
let _tokenExpiry = 0;

async function getToken() {
  if (_token && Date.now() < _tokenExpiry) return _token;
  let saJson = process.env.GOOGLE_SA_JSON;
  let sa;
  try { sa = JSON.parse(saJson); if (typeof sa === 'string') sa = JSON.parse(sa); } catch(e) { throw new Error('SA JSON parse failed: '+e.message); }
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({alg:'RS256',typ:'JWT'})).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  const payload = Buffer.from(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now+3600, iat: now,
  })).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(`${header}.${payload}`);
  const sig = sign.sign({key:sa.private_key,padding:crypto.constants.RSA_PKCS1_PADDING},'base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  const jwt = `${header}.${payload}.${sig}`;
  const body = `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(jwt)}`;
  const res = await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});
  const d = await res.json();
  if (!d.access_token) throw new Error('Token failed: '+JSON.stringify(d));
  _token = d.access_token;
  _tokenExpiry = Date.now() + (d.expires_in-60)*1000;
  return _token;
}

async function appendRow(range, values) {
  const token = await getToken();
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED`;
  const res = await fetch(url,{method:'POST',headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({values})});
  if (!res.ok) throw new Error('Sheets error: '+await res.text());
  return await res.json();
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type','application/json');
  
  if (req.method === 'GET' && req.url === '/health') {
    res.end(JSON.stringify({ok:true,service:'airner-sheet-bridge'}));
    return;
  }
  
  if (req.method !== 'POST') { res.writeHead(405); res.end('{}'); return; }
  
  if (req.headers['x-bridge-secret'] !== SECRET) {
    res.writeHead(401); res.end(JSON.stringify({error:'Unauthorized'})); return;
  }
  
  let body = '';
  req.on('data', c => body += c);
  req.on('end', async () => {
    try {
      const data = JSON.parse(body);
      const { type } = data;
      
      if (type === 'submission') {
        const { task_id, worker_id, proof, payout_usdc, submitted_at } = data;
        const row = [task_id, worker_id, (proof||'').substring(0,500), submitted_at||new Date().toISOString(), 'pending_payment', String(payout_usdc||0), 'USDC'];
        await appendRow('Submissions!A:G', [row]);
        console.log('[bridge] Submission written:', task_id, worker_id, '$'+payout_usdc);
        res.end(JSON.stringify({ok:true}));
      } else if (type === 'task') {
        const { task_id, title, task_type, description, payout_usdc, workers_needed, deadline_hours, language, job_url } = data;
        const row = [task_id, title, task_type, description, String(payout_usdc||0), String(workers_needed||1), String(deadline_hours||24), language||'Any', 'Open', new Date().toISOString(), job_url||''];
        await appendRow('Tasks!A:K', [row]);
        console.log('[bridge] Task written:', task_id);
        res.end(JSON.stringify({ok:true}));
      } else {
        res.writeHead(400); res.end(JSON.stringify({error:'Unknown type: '+type}));
      }
    } catch(e) {
      console.error('[bridge] Error:', e.message);
      res.writeHead(500); res.end(JSON.stringify({error:e.message}));
    }
  });
});

server.listen(PORT, () => console.log('[bridge] Listening on port '+PORT));
