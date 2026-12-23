const socket = io({ transports: ['websocket', 'polling'] });

let selectedMode = '1v1';
let currentRoom = null;
let myHp = 200;
let myMaxHp = 200;
let myKills = 0;
let myPos = { lat: null, lng: null, heading: 0 };
let otherPlayers = {};
let gpsWatchId = null;

const connStatus = document.getElementById('conn-status');
const lobbyScreen = document.getElementById('lobby-screen');
const roomScreen = document.getElementById('room-screen');
const hud = document.getElementById('hud');
const crosshair = document.getElementById('crosshair');
const lobbyMsg = document.getElementById('lobby-msg');

function showToast(text) {
  const t = document.getElementById('toast');
  t.textContent = text;
  t.style.display = 'block';
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => { t.style.display = 'none'; }, 2200);
}

function showScreen(name) {
  lobbyScreen.classList.toggle('hidden', name !== 'lobby');
  roomScreen.classList.toggle('hidden', name !== 'room');
  hud.classList.toggle('active', name === 'game');
  crosshair.style.display = name === 'game' ? 'block' : 'none';
}

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.1, 500);
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('ar-canvas'), alpha: true, antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);

const targetMeshes = {};
const targetGeo = new THREE.OctahedronGeometry(1.2, 0);

function syncTargetMeshes() {
  const activeIds = new Set(Object.keys(otherPlayers).filter(id => id !== socket.id));
  Object.keys(targetMeshes).forEach(id => {
    if (!activeIds.has(id)) {
      scene.remove(targetMeshes[id]);
      delete targetMeshes[id];
    }
  });

  let idx = 0;
  activeIds.forEach(id => {
    if (!targetMeshes[id]) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xff3b30, wireframe: true });
      const mesh = new THREE.Mesh(targetGeo, mat);
      scene.add(mesh);
      targetMeshes[id] = mesh;
    }
    const angle = ((idx - (activeIds.size - 1) / 2) * 0.45) - (myPos.heading || 0) * (Math.PI / 180);
    const dist = 10;
    targetMeshes[id].position.set(Math.sin(angle) * dist, 0, -Math.cos(angle) * dist);
    targetMeshes[id].rotation.y += 0.04;
    idx++;
  });
}

function renderLoop() {
  requestAnimationFrame(renderLoop);
  syncTargetMeshes();
  renderer.render(scene, camera);
}
renderLoop();

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

async function startSensors() {
  try {
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      const vid = document.getElementById('camera-bg');
      vid.srcObject = stream;
      vid.style.display = 'block';
    }
  } catch (_) {}

  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    try { await DeviceOrientationEvent.requestPermission(); } catch (_) {}
  }
  window.addEventListener('deviceorientation', (e) => {
    const heading = typeof e.webkitCompassHeading === 'number'
      ? e.webkitCompassHeading
      : (typeof e.alpha === 'number' ? (360 - e.alpha) % 360 : myPos.heading);
    myPos.heading = heading || 0;
    if (currentRoom) {
      socket.emit('updatePosition', {
        code: currentRoom.code,
        lat: myPos.lat,
        lng: myPos.lng,
        heading: myPos.heading
      });
    }
  });

  if (navigator.geolocation && !gpsWatchId) {
    gpsWatchId = navigator.geolocation.watchPosition((pos) => {
      myPos.lat = pos.coords.latitude;
      myPos.lng = pos.coords.longitude;
      document.getElementById('hud-gps').textContent =
        `GPS: ${myPos.lat.toFixed(5)}, ${myPos.lng.toFixed(5)}`;
      if (currentRoom) {
        socket.emit('updatePosition', {
          code: currentRoom.code,
          lat: myPos.lat,
          lng: myPos.lng,
          heading: myPos.heading
        });
      }
    }, () => {
      document.getElementById('hud-gps').textContent = 'GPS: ไม่สามารถเข้าถึงตำแหน่งได้';
    }, { enableHighAccuracy: true });
  }
}

document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    selectedMode = btn.dataset.mode;
    document.getElementById('group-options').style.display = selectedMode === 'group' ? 'block' : 'none';
  });
});

document.getElementById('create-room-btn').addEventListener('click', () => {
  lobbyMsg.textContent = '';
  const name = document.getElementById('player-name').value.trim() || 'Player';
  const maxPlayers = Number(document.getElementById('max-players').value) || 4;
  const maxHp = Math.max(100, Math.min(500, Number(document.getElementById('max-hp').value) || 200));

  socket.emit('createRoom', { mode: selectedMode, maxPlayers, maxHp, name }, (res) => {
    if (!res || !res.ok) {
      lobbyMsg.textContent = (res && res.error) || 'สร้างห้องไม่สำเร็จ';
      return;
    }
    currentRoom = res.room;
    renderRoom(res.room);
    showScreen('room');
  });
});

document.getElementById('join-room-btn').addEventListener('click', () => {
  lobbyMsg.textContent = '';
  const code = document.getElementById('join-code-input').value.trim();
  const name = document.getElementById('player-name').value.trim() || 'Player';

  if (!/^\d{5}$/.test(code)) {
    lobbyMsg.textContent = 'กรุณากรอกรหัสห้อง 5 หลักให้ถูกต้อง';
    return;
  }

  socket.emit('joinRoom', { code, name }, (res) => {
    if (!res || !res.ok) {
      lobbyMsg.textContent = (res && res.error) || 'ไม่พบรหัสห้องนี้';
      return;
    }
    currentRoom = res.room;
    renderRoom(res.room);
    showScreen('room');
  });
});

document.getElementById('start-match-btn').addEventListener('click', () => {
  if (!currentRoom) return;
  socket.emit('startMatch', { code: currentRoom.code });
});

function leaveRoomNow() {
  if (currentRoom) {
    socket.emit('leaveRoom', { code: currentRoom.code });
  }
  currentRoom = null;
  otherPlayers = {};
  myKills = 0;
  showScreen('lobby');
}

document.getElementById('leave-room-btn').addEventListener('click', leaveRoomNow);
document.getElementById('hud-leave-btn').addEventListener('click', leaveRoomNow);

document.getElementById('fire-btn').addEventListener('click', () => {
  if (!currentRoom) return;
  const enemyIds = Object.keys(otherPlayers).filter(id => id !== socket.id);
  if (enemyIds.length === 0) {
    showToast('ยังไม่มีผู้เล่นอื่นในห้อง');
    return;
  }
  const targetId = enemyIds[0];
  socket.emit('playerHit', {
    code: currentRoom.code,
    targetId,
    damage: 25,
    distance: 10
  });
  showToast('ยิงออกไป!');
});

function renderRoom(room) {
  currentRoom = room;
  otherPlayers = { ...(room.players || {}) };
  const me = room.players[socket.id];
  if (me) {
    myHp = me.hp;
    myMaxHp = me.maxHp;
    myKills = me.kills || 0;
  }

  document.getElementById('room-code-display').textContent = room.code;
  document.getElementById('room-info-display').textContent =
    `โหมด: ${room.mode === '1v1' ? '1v1' : 'กลุ่ม'} (${Object.keys(room.players).length}/${room.maxPlayers}) | HP: ${room.maxHp}`;

  const listEl = document.getElementById('room-players-list');
  listEl.innerHTML = Object.values(room.players).map(p =>
    `<div>• ${p.name} ${p.id === socket.id ? '(คุณ)' : ''} ${p.id === room.hostId ? '[หัวหน้าห้อง]' : ''}</div>`
  ).join('');

  const startBtn = document.getElementById('start-match-btn');
  startBtn.style.display = room.hostId === socket.id ? 'block' : 'none';
  document.getElementById('hud-room-code').textContent = room.code;
  updateHpHud();
}

function updateHpHud() {
  document.getElementById('hud-hp-text').textContent = `${myHp} / ${myMaxHp}`;
  document.getElementById('hud-kills').textContent = myKills;
  const pct = Math.max(0, Math.min(100, (myHp / myMaxHp) * 100));
  const fill = document.getElementById('hud-hp-fill');
  fill.style.width = `${pct}%`;
  fill.style.background = pct > 50 ? '#22c55e' : (pct > 25 ? '#eab308' : '#ef4444');
}

socket.on('connect', () => {
  connStatus.textContent = 'เชื่อมต่อเซิร์ฟเวอร์เรียบร้อยแล้ว';
  connStatus.style.color = '#4ade80';
});

socket.on('disconnect', () => {
  connStatus.textContent = 'ขาดการเชื่อมต่อจากเซิร์ฟเวอร์ กำลังเชื่อมต่อใหม่...';
  connStatus.style.color = '#f87171';
});

socket.on('roomUpdate', (room) => {
  renderRoom(room);
});

socket.on('matchStarted', async (room) => {
  renderRoom(room);
  showScreen('game');
  await startSensors();
  showToast('เริ่มเกมแล้ว!');
});

socket.on('playerMoved', ({ id, lat, lng, heading }) => {
  if (!otherPlayers[id]) otherPlayers[id] = { id };
  otherPlayers[id].lat = lat;
  otherPlayers[id].lng = lng;
  otherPlayers[id].heading = heading;
});

socket.on('hitEvent', ({ shooterId, targetId, damage, newHp }) => {
  if (otherPlayers[targetId]) otherPlayers[targetId].hp = newHp;
  if (targetId === socket.id) {
    myHp = newHp;
    updateHpHud();
    showToast(`คุณโดนยิง -${damage} HP!`);
  } else if (shooterId === socket.id) {
    showToast(`ยิงโดนเป้าหมาย -${damage} HP!`);
  }
});

socket.on('playerEliminated', ({ shooterId, targetId, room }) => {
  if (room && room.players && room.players[socket.id]) {
    myKills = room.players[socket.id].kills || 0;
  }
  updateHpHud();
  if (targetId === socket.id) {
    showToast('คุณถูกกำจัดแล้ว!');
  } else if (shooterId === socket.id) {
    showToast('กำจัดเป้าหมายสำเร็จ!');
  }
});
