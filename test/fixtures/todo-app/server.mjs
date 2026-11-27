// Tiny full-stack app with one planted bug: adding a todo with an empty title crashes the API.
import http from 'node:http';
import fs from 'node:fs';
const PORT = Number(process.env.PORT || 4319);
const todos = [{ id: 1, title: 'Buy milk' }];
const page = fs.readFileSync(new URL('./public/index.html', import.meta.url));
http.createServer((req, res) => {
  const id = req.headers['x-shipcheck-id'] || '-';
  if (req.url === '/' ) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page); }
  if (req.url === '/api/todos' && req.method === 'GET') { console.log(`GET /api/todos 200 id=${id}`); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(todos)); }
  if (req.url === '/api/todos' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        const title = data.title.trim(); // BUG: title is missing when the box is empty
        const t = { id: todos.length + 1, title };
        todos.push(t);
        console.log(`POST /api/todos 201 id=${id}`);
        res.writeHead(201, { 'content-type': 'application/json' }); res.end(JSON.stringify(t));
      } catch (err) {
        console.error(`POST /api/todos 500 id=${id}`);
        console.error(err.stack);
        res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'Internal Server Error' }));
      }
    });
    return;
  }
  res.writeHead(404); res.end('not found');
}).listen(PORT, () => console.log(`todo app on http://localhost:${PORT}`));
