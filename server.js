const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, maxPayload: 50 * 1024 * 1024 });

// Keep Render free instances awake while a tab is open
app.get('/health', (req, res) => res.sendStatus(200));

// Serve frontend files from the public directory
app.use(express.static(path.join(__dirname, 'public')));

let history = [];
let users = {};

const PERSISTENT_TYPES = new Set(['clear', 'stroke', 'fill', 'square', 'lasso_paste']);
// shortcut: 2000-event / 64MB cap, add persistence/sharding when boards must live longer
const MAX_HISTORY = 2000;
const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_DATA = 24 * 1024 * 1024;

function isValidImageData(data) {
  return typeof data === 'string' && data.startsWith('data:image/png;base64,') && data.length <= MAX_IMAGE_DATA;
}

wss.on('connection', (ws) => {
  const connId = Math.random().toString(36).slice(2);
  ws.id = connId;
  ws.isAlive = true;

  console.log('Client connected:', connId);

  // Send existing history to the new user
  ws.send(JSON.stringify({ type: 'sync', history, users }));

  ws.on('pong', () => { ws.isAlive = true; });
  const heartbeat = setInterval(() => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  }, 15000);

  ws.on('message', (message) => {
    const messageStr = message.toString();
    try {
      const msg = JSON.parse(messageStr);

      if (msg.type === 'join') {
        ws.userId = msg.id;
        users[msg.id] = { ...users[msg.id], name: msg.name, color: msg.color, connId };
        broadcast(JSON.stringify({ type: 'join', id: msg.id, name: msg.name, color: msg.color }));
        return;
      }

      if (msg.type === 'cursor') {
        ws.userId = msg.id;
        users[msg.id] = { cursor: msg.pos, name: msg.name, color: msg.color, connId };
        broadcast(messageStr, ws);
        return;
      }
      
      if (msg.type === 'disconnect') {
        if (msg.id) {
          if (users[msg.id] && users[msg.id].connId === connId) delete users[msg.id];
          if (ws.userId === msg.id) ws.userId = null;
          broadcast(messageStr, ws);
        }
        return;
      }

      if (msg.type === 'lasso_paste' && !isValidImageData(msg.dataUrl)) {
        if (msg.strokeId) ws.send(JSON.stringify({ type: 'reject', strokeId: msg.strokeId }));
        return;
      }

      if (msg.type === 'clear') {
        history = [msg];
      } else if (msg.type === 'undo') {
        if (msg.strokeId) {
          history = history.filter(e => e.strokeId !== msg.strokeId);
        }
      } else if (PERSISTENT_TYPES.has(msg.type)) {
        history.push(msg);
        if (history.length > MAX_HISTORY) history.shift();
        if (msg.type === 'lasso_paste') {
          while (JSON.stringify(history).length > MAX_HISTORY_BYTES && history.length > 1) history.shift();
        }
      }

      broadcast(messageStr, ws);
    } catch (e) {
      console.error('Error parsing message', e);
    }
  });

  ws.on('close', () => {
    clearInterval(heartbeat);
    console.log('Client disconnected:', connId);
    if (ws.userId && users[ws.userId] && users[ws.userId].connId === connId) {
      delete users[ws.userId];
      broadcast(JSON.stringify({ type: 'disconnect', id: ws.userId }));
    }
  });
});

function broadcast(data, excludeWs) {
  wss.clients.forEach((client) => {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  });
}

// Use PORT from environment or 3000
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`GarlicPhone Server is running on port ${PORT}`);
});
