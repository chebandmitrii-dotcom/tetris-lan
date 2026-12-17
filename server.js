const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');
const os = require('os');

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    if (cleanUrl === '/' || cleanUrl === '/index.html') {
        fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
            if (err) {
                res.writeHead(500);
                return res.end('Ошибка загрузки index.html');
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(data);
        });
    } else {
        res.writeHead(404);
        res.end('Not found');
    }
});

const wss = new WebSocket.Server({ server });

// Map<roomCode, { players: WebSocket[], sharedQueue: number[], queueCursor: number }>
const rooms = new Map();

function generateRoomCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    do {
        code = '';
        for (let i = 0; i < 4; i++) {
            const idx = crypto.randomInt(0, alphabet.length);
            code += alphabet[idx];
        }
    } while (rooms.has(code));
    return code;
}

function createBag() {
    const bag = [1, 2, 3, 4, 5, 6, 7];
    for (let i = bag.length - 1; i > 0; i--) {
        const j = crypto.randomInt(0, i + 1);
        [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    return bag;
}

function createRoom(code) {
    const sharedQueue = [];
    for (let i = 0; i < 4; i++) {
        sharedQueue.push(...createBag());
    }
    const room = {
        code,
        players: [],
        sharedQueue,
        queueCursor: 0
    };
    rooms.set(code, room);
    return room;
}

function ensureQueueLength(room, minAhead = 14) {
    while (room.sharedQueue.length - room.queueCursor < minAhead) {
        room.sharedQueue.push(...createBag());
    }
}

function broadcastRoom(room, obj, excludeWs = null) {
    const payload = JSON.stringify(obj);
    room.players.forEach((client) => {
        if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
            client.send(payload);
        }
    });
}

function detachPlayer(ws) {
    const roomCode = ws.roomCode;
    if (!roomCode || !rooms.has(roomCode)) return;

    const room = rooms.get(roomCode);
    room.players = room.players.filter((client) => client !== ws);
    ws.roomCode = null;

    if (room.players.length === 0) {
        rooms.delete(roomCode);
        console.log(`Комната ${roomCode} удалена (пусто).`);
    } else {
        broadcastRoom(room, { type: 'OPPONENT_LEFT' });
        console.log(`Игрок покинул комнату ${roomCode}. Осталось: ${room.players.length}/2`);
    }
}

wss.on('connection', (ws) => {
    ws.on('message', (message) => {
        let data;
        try {
            data = JSON.parse(message.toString());
        } catch {
            return;
        }

        if (data.type === 'CREATE_ROOM') {
            detachPlayer(ws);
            const code = generateRoomCode();
            const room = createRoom(code);
            room.players.push(ws);
            ws.roomCode = code;

            console.log(`Создана комната ${code} (1/2)`);
            ws.send(JSON.stringify({ type: 'ROOM_CREATED', roomCode: code }));
            return;
        }

        if (data.type === 'JOIN_ROOM') {
            const code = String(data.roomCode || '').trim().toUpperCase();
            if (!code || !rooms.has(code)) {
                ws.send(JSON.stringify({ type: 'ROOM_NOT_FOUND', roomCode: code }));
                return;
            }

            const room = rooms.get(code);
            if (room.players.length >= 2) {
                ws.send(JSON.stringify({ type: 'FULL', roomCode: code }));
                return;
            }

            detachPlayer(ws);
            room.players.push(ws);
            ws.roomCode = code;

            console.log(`Игрок вошёл в комнату ${code} (2/2)`);

            room.sharedQueue = [];
            for (let i = 0; i < 4; i++) {
                room.sharedQueue.push(...createBag());
            }
            const initialPieces = room.sharedQueue.slice(0, 21);
            room.queueCursor = 21;

            room.players.forEach((client, index) => {
                if (client.readyState === WebSocket.OPEN) {
                    client.send(JSON.stringify({
                        type: 'START',
                        roomCode: code,
                        playerId: index + 1,
                        pieces: initialPieces
                    }));
                }
            });
            return;
        }

        if (!ws.roomCode || !rooms.has(ws.roomCode)) return;
        const room = rooms.get(ws.roomCode);

        if (data.type === 'REQUEST_PIECES') {
            ensureQueueLength(room, 14);
            const nextChunk = room.sharedQueue.slice(room.queueCursor, room.queueCursor + 14);
            room.queueCursor += nextChunk.length;

            broadcastRoom(room, {
                type: 'PIECES_BATCH',
                pieces: nextChunk
            });
            return;
        }

        broadcastRoom(room, data, ws);
    });

    ws.on('close', () => {
        detachPlayer(ws);
    });
});

function getLocalIP() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return 'localhost';
}

server.listen(PORT, '0.0.0.0', () => {
    console.log('====================================');
    console.log(`TetVis сервер запущен на порту ${PORT}!`);
    console.log(`Локально:  http://localhost:${PORT}`);
    console.log(`В сети:    http://${getLocalIP()}:${PORT}`);
    console.log('====================================');
});