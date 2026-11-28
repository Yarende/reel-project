// Run locally: node server.js  →  http://127.0.0.1:7000/manifest.json
const http = require('http');
const handler = require('./api/index');

const port = process.env.PORT || 7000;
http.createServer((req, res) => handler(req, res)).listen(port, () => {
  console.log(`reel addon running at http://127.0.0.1:${port}/manifest.json`);
});
