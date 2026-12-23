const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

// เสิร์ฟไฟล์หน้าเว็บเกมจากโฟลเดอร์ public/index.html อัตโนมัติ
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const rooms = {};

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'Light Wars AR Combined Hub',
    activeRooms: Object.keys(rooms).length,
    totalPlayers: io.engine.clientsCount
  });
});

function generateRoomCode() {
  let code;
  do {
    code = String(Math.floor(10000 + Math.random() * 90000));
  } while (rooms[code]);
  return code;
}

io.on('connection', (socket) => {
  console.log('Connected:', socket.id);

  // สร้างห้อง (1v1 หรือ group)
  socket.on('createRoom', ({ mode = '1v1', maxPlayers = 2, maxHp = 200, name = 'Player' }, cb) => {
    const code = generateRoomCode();
    const hpValue = Math.max(100, Math.min(500, Number(maxHp) || 200));
    const room = {
      code,
      mode,
      maxPlayers: mode === '1v1' ? 2 : Number(maxPlayers) || 4,
      maxHp: hpValue,
      status: 'waiting',
      hostId: socket.id,
      players: {
        [socket.id]: {
          id: socket.id,
          name,
          team: 'A',
          hp: hpValue,
          maxHp: hpValue,
          lat: null,
          lng: null,
          heading: 0,
          kills: 0
        }
      }
    };

    rooms[code] = room;
    socket.join(code);
    socket.data.roomCode = code;

    if (typeof cb === 'function') cb({ ok: true, room });
    io.to(code).emit('roomUpdate', room);
  });

  // เข้าร่วมห้องด้วยรหัส 5 หลักจริง (ไม่สร้างห้องใหม่ถ้าไม่พบ)
  socket.on('joinRoom', ({ code, name = 'Player' }, cb) => {
    const roomCode = String(code || '').trim();
    const room = rooms[roomCode];

    if (!room) {
      if (typeof cb === 'function') cb({ ok: false, error: 'ไม่พบรหัสห้องนี้ กรุณาตรวจสอบรหัสอีกครั้ง' });
      return;
    }

    const playerCount = Object.keys(room.players).length;
    if (playerCount >= room.maxPlayers) {
      if (typeof cb === 'function') cb({ ok: false, error: 'ห้องนี้เต็มแล้ว' });
      return;
    }

    if (room.status === 'playing') {
      if (typeof cb === 'function') cb({ ok: false, error: 'ห้องนี้เริ่มเกมไปแล้ว' });
      return;
    }

    const team = playerCount % 2 === 0 ? 'A' : 'B';
    room.players[socket.id] = {
      id: socket.id,
      name,
      team,
      hp: room.maxHp,
      maxHp: room.maxHp,
      lat: null,
      lng: null,
      heading: 0,
      kills: 0
    };

    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    if (typeof cb === 'function') cb({ ok: true, room });
    io.to(roomCode).emit('roomUpdate', room);
  });

  // เริ่มแมตช์
  socket.on('startMatch', ({ code }) => {
    const roomCode = String(code || socket.data.roomCode || '').trim();
    const room = rooms[roomCode];
    if (!room || room.hostId !== socket.id) return;

    room.status = 'playing';
    Object.values(room.players).forEach((p) => {
      p.hp = room.maxHp;
    });

    io.to(roomCode).emit('matchStarted', room);
  });

  // ซิงค์พิกัด GPS และทิศทางเล็ง
  socket.on('updatePosition', ({ code, lat, lng, heading }) => {
    const roomCode = String(code || socket.data.roomCode || '').trim();
    const room = rooms[roomCode];
    if (!room || !room.players[socket.id]) return;

    const p = room.players[socket.id];
    p.lat = lat;
    p.lng = lng;
    p.heading = heading;

    socket.to(roomCode).emit('playerMoved', {
      id: socket.id,
      lat,
      lng,
      heading
    });
  });

  // ยิงโดนเป้าหมาย
  socket.on('playerHit', ({ code, targetId, damage = 25, distance = 0 }) => {
    const roomCode = String(code || socket.data.roomCode || '').trim();
    const room = rooms[roomCode];
    if (!room || !room.players[targetId]) return;

    const target = room.players[targetId];
    target.hp = Math.max(0, target.hp - Number(damage));

    io.to(roomCode).emit('hitEvent', {
      shooterId: socket.id,
      targetId,
      damage: Number(damage),
      distance,
      newHp: target.hp
    });

    if (target.hp <= 0 && room.players[socket.id]) {
      room.players[socket.id].kills += 1;
      io.to(roomCode).emit('playerEliminated', {
        shooterId: socket.id,
        targetId,
        room
      });
    }
  });

  // ออกจากห้อง / ตัดการเชื่อมต่อ
  const leaveCurrentRoom = () => {
    const roomCode = socket.data.roomCode;
    if (!roomCode || !rooms[roomCode]) return;

    const room = rooms[roomCode];
    delete room.players[socket.id];
    socket.leave(roomCode);
    socket.data.roomCode = null;

    const leftIds = Object.keys(room.players);
    if (leftIds.length === 0) {
      delete rooms[roomCode];
    } else {
      if (room.hostId === socket.id) {
        room.hostId = leftIds[0];
      }
      io.to(roomCode).emit('roomUpdate', room);
    }
  };

  socket.on('leaveRoom', leaveCurrentRoom);
  socket.on('disconnect', leaveCurrentRoom);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Light Wars AR Combined Hub running on port', PORT);
});
