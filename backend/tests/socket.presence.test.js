const assert = require('assert');
const http = require('http');
const path = require('path');
const { EventEmitter } = require('events');

const socketModulePath = path.resolve(__dirname, '../src/config/socket.js');
const dbModulePath = path.resolve(__dirname, '../src/config/database.js');
const jwtModulePath = path.resolve(__dirname, '../src/utils/jwt.js');

/**
 * Create a lightweight fake Socket.IO socket backed by EventEmitter.
 */
function createFakeSocket({ id, token, user } = {}) {
  const socket = new EventEmitter();
  socket.id = id;
  socket.handshake = { auth: token !== undefined ? { token } : {} };
  if (user) {
    socket.user = user;
  }
  socket.joinedRooms = new Set();
  socket.leftRooms = [];
  socket.emitted = [];
  socket.roomBroadcasts = [];

  socket.join = (room) => {
    socket.joinedRooms.add(room);
  };
  socket.leave = (room) => {
    socket.joinedRooms.delete(room);
    socket.leftRooms.push(room);
  };
  socket.emit = (event, payload) => {
    socket.emitted.push({ event, payload });
  };
  socket.to = (room) => ({
    emit: (event, payload) => {
      socket.roomBroadcasts.push({ room, event, payload });
    },
  });

  return socket;
}

/**
 * Load socket.js fresh with stubbed database and jwt modules in require.cache.
 */
function loadSocketModuleWithMocks({ prismaMock, verifyTokenMock }) {
  delete require.cache[socketModulePath];

  require.cache[dbModulePath] = {
    id: dbModulePath,
    filename: dbModulePath,
    loaded: true,
    exports: prismaMock,
  };

  require.cache[jwtModulePath] = {
    id: jwtModulePath,
    filename: jwtModulePath,
    loaded: true,
    exports: {
      verifyToken: verifyTokenMock,
      generateAccessToken: () => 'fake-access-token',
      generateRefreshToken: () => 'fake-refresh-token',
    },
  };

  return require(socketModulePath);
}

/**
 * Run all middleware registered on the Socket.IO root namespace.
 */
function runMiddlewares(io, socket) {
  const fns = io.sockets._fns || io.of('/')._fns || [];
  return new Promise((resolve) => {
    let index = 0;
    const next = (err) => {
      if (err) {
        resolve(err);
        return;
      }
      const fn = fns[index++];
      if (!fn) {
        resolve(null);
        return;
      }
      fn(socket, next);
    };
    next();
  });
}

/**
 * Trigger the Socket.IO connection listener(s) directly with a fake socket.
 */
function triggerConnection(io, socket) {
  EventEmitter.prototype.emit.call(io.sockets, 'connection', socket);
}

/**
 * Flush pending microtasks/promises triggered by async socket event handlers.
 */
function flushAsync() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function runTests() {
  const originalDbCache = require.cache[dbModulePath];
  const originalJwtCache = require.cache[jwtModulePath];

  const state = {
    users: new Map(),
    memberships: new Map(),
    findUniqueCalls: [],
    updateCalls: [],
    findUniqueOverride: null,
  };

  const prismaMock = {
    user: {
      findUnique: async ({ where }) => state.users.get(where.id) || null,
    },
    groupMember: {
      findUnique: async (args) => {
        state.findUniqueCalls.push(args);
        if (typeof state.findUniqueOverride === 'function') {
          return state.findUniqueOverride(args);
        }
        const { groupId, userId } = args.where.groupId_userId;
        return state.memberships.get(`${groupId}:${userId}`) || null;
      },
      update: async (args) => {
        state.updateCalls.push(args);
        return args;
      },
    },
  };

  const verifyTokenMock = (token) => {
    if (token === 'valid-alice') {
      return { id: 'userA', email: 'alice@example.com', role: 'user' };
    }
    if (token === 'valid-bob') {
      return { id: 'userB', email: 'bob@example.com', role: 'user' };
    }
    if (token === 'valid-inactive') {
      return { id: 'userInactive', email: 'inactive@example.com', role: 'user' };
    }
    if (token === 'valid-missing') {
      return { id: 'userMissing', email: 'missing@example.com', role: 'user' };
    }
    const err = new Error('Invalid token');
    err.statusCode = 401;
    throw err;
  };

  let httpServer = null;
  let io = null;

  try {
    const socketMod = loadSocketModuleWithMocks({ prismaMock, verifyTokenMock });
    const {
      PresenceTracker,
      initSocket,
      getIO,
      emitToGroup,
      emitToUser,
      evictUserFromGroup,
      evictAllFromGroup,
      getOnlineUserIds,
    } = socketMod;

    // ─── 1. PresenceTracker multi-tab tests ──────────────────────────────────
    const tracker = new PresenceTracker();
    assert.deepStrictEqual(tracker.getOnlineUserIds('group1'), []);

    // Add 2 sockets for userA in group1
    assert.strictEqual(tracker.add('group1', 'userA', 'sockA1'), true);
    assert.strictEqual(tracker.add('group1', 'userA', 'sockA2'), false);
    assert.deepStrictEqual(tracker.getOnlineUserIds('group1'), ['userA']);

    // Add userB in group1
    assert.strictEqual(tracker.add('group1', 'userB', 'sockB1'), true);
    assert.deepStrictEqual(tracker.getOnlineUserIds('group1').sort(), ['userA', 'userB']);

    // Remove 1st socket for userA -> stays online
    assert.strictEqual(tracker.remove('group1', 'userA', 'sockA1'), false);
    assert.deepStrictEqual(tracker.getOnlineUserIds('group1').sort(), ['userA', 'userB']);

    // Remove 2nd socket for userA -> goes offline
    assert.strictEqual(tracker.remove('group1', 'userA', 'sockA2'), true);
    assert.deepStrictEqual(tracker.getOnlineUserIds('group1'), ['userB']);

    // Removing unknown entries is safe and returns false
    assert.strictEqual(tracker.remove('group1', 'userA', 'sockA2'), false);
    assert.strictEqual(tracker.remove('missing-group', 'userX', 'sockX'), false);

    // Removing last user cleans up the group map
    assert.strictEqual(tracker.remove('group1', 'userB', 'sockB1'), true);
    assert.deepStrictEqual(tracker.getOnlineUserIds('group1'), []);
    assert.strictEqual(tracker.groups.size, 0);

    // Multi-group disconnect handling via removeSocket
    tracker.add('group1', 'userA', 'tab1');
    tracker.add('group1', 'userA', 'tab2');
    tracker.add('group2', 'userA', 'tab1');
    tracker.add('group2', 'userB', 'tabB');

    // Closing tab2 removes userA only from tab2; still online in group1 via tab1
    const affectedAfterTab2 = tracker.removeSocket('tab2', 'userA');
    assert.deepStrictEqual(affectedAfterTab2, []);
    assert.deepStrictEqual(tracker.getOnlineUserIds('group1'), ['userA']);

    // Closing tab1 removes userA from both group1 and group2
    const affectedAfterTab1 = tracker.removeSocket('tab1', 'userA');
    assert.deepStrictEqual(affectedAfterTab1.sort(), ['group1', 'group2']);
    assert.deepStrictEqual(tracker.getOnlineUserIds('group1'), []);
    assert.deepStrictEqual(tracker.getOnlineUserIds('group2'), ['userB']);

    // Closing tabB without explicit userId still removes userB and cleans up
    const affectedAfterTabB = tracker.removeSocket('tabB');
    assert.deepStrictEqual(affectedAfterTabB, ['group2']);
    assert.strictEqual(tracker.groups.size, 0);

    // PresenceTracker removeUser & removeGroup
    tracker.add('groupA', 'user1', 's1');
    tracker.add('groupA', 'user1', 's2');
    tracker.add('groupA', 'user2', 's3');
    tracker.add('groupB', 'user1', 's4');
    assert.strictEqual(tracker.removeUser('groupA', 'user1'), true);
    assert.strictEqual(tracker.removeUser('groupA', 'user1'), false);
    assert.deepStrictEqual(tracker.getOnlineUserIds('groupA'), ['user2']);
    assert.deepStrictEqual(tracker.getOnlineUserIds('groupB'), ['user1']);
    assert.strictEqual(tracker.removeGroup('groupA'), true);
    assert.strictEqual(tracker.removeGroup('groupA'), false);
    assert.deepStrictEqual(tracker.getOnlineUserIds('groupA'), []);
    assert.deepStrictEqual(tracker.getOnlineUserIds('groupB'), ['user1']);
    tracker.clear();

    // ─── 2. Auth middleware tests ────────────────────────────────────────────
    assert.strictEqual(getIO(), null);

    // Safe no-op emits before initSocket
    emitToGroup('group1', 'group:test', { ok: true });
    emitToUser('userA', 'user:test', { ok: true });
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);

    state.users.set('userA', {
      id: 'userA',
      fullName: 'Alice Nguyen',
      email: 'alice@example.com',
      role: 'user',
      avatar: '/uploads/avatars/a.png',
      isActive: true,
    });
    state.users.set('userInactive', {
      id: 'userInactive',
      fullName: 'Inactive User',
      email: 'inactive@example.com',
      role: 'user',
      avatar: null,
      isActive: false,
    });
    state.memberships.set('group1:userA', {
      id: 'gm1',
      groupId: 'group1',
      userId: 'userA',
      role: 'member',
    });

    httpServer = http.createServer();
    io = initSocket(httpServer);
    assert.strictEqual(getIO(), io);

    const emittedToRooms = [];
    const originalTo = io.to.bind(io);
    io.to = (room) => {
      const target = originalTo(room);
      return {
        emit: (event, payload) => {
          emittedToRooms.push({ room, event, payload });
          return target.emit(event, payload);
        },
      };
    };

    // Missing token
    const missingTokenErr = await runMiddlewares(io, createFakeSocket({ id: 's-no-tok' }));
    assert.ok(missingTokenErr instanceof Error);

    // Non-string token
    const badTypeErr = await runMiddlewares(io, createFakeSocket({ id: 's-bad-tok', token: 123 }));
    assert.ok(badTypeErr instanceof Error);

    // Invalid JWT
    const invalidErr = await runMiddlewares(
      io,
      createFakeSocket({ id: 's-inv-tok', token: 'bad-token' })
    );
    assert.ok(invalidErr instanceof Error);

    // User not found
    const missingUserErr = await runMiddlewares(
      io,
      createFakeSocket({ id: 's-missing', token: 'valid-missing' })
    );
    assert.ok(missingUserErr instanceof Error);

    // Inactive user
    const inactiveErr = await runMiddlewares(
      io,
      createFakeSocket({ id: 's-inactive', token: 'valid-inactive' })
    );
    assert.ok(inactiveErr instanceof Error);

    // Active user succeeds and attaches expected fields
    const aliceTab1 = createFakeSocket({ id: 'alice-tab1', token: 'valid-alice' });
    const okErr = await runMiddlewares(io, aliceTab1);
    assert.strictEqual(okErr, null);
    assert.deepStrictEqual(aliceTab1.user, {
      id: 'userA',
      fullName: 'Alice Nguyen',
      email: 'alice@example.com',
      role: 'user',
      avatar: '/uploads/avatars/a.png',
    });

    // ─── 3. Event authorization & multi-tab handler tests ───────────────────
    triggerConnection(io, aliceTab1);
    assert.ok(aliceTab1.joinedRooms.has('user:userA'));

    // Helper emitToGroup / emitToUser forward to rooms
    emitToGroup('group1', 'group:message', { id: 'm1' });
    emitToUser('userA', 'group:members_updated', { groupId: 'group1' });
    assert.deepStrictEqual(emittedToRooms.slice(-2), [
      { room: 'group:group1', event: 'group:message', payload: { id: 'm1' } },
      { room: 'user:userA', event: 'group:members_updated', payload: { groupId: 'group1' } },
    ]);

    // Invalid groupId rejected on group:join (with ack and without ack)
    let joinAck = null;
    aliceTab1.emit = (event, payload) => aliceTab1.emitted.push({ event, payload });
    EventEmitter.prototype.emit.call(aliceTab1, 'group:join', { groupId: '   ' }, (res) => {
      joinAck = res;
    });
    await flushAsync();
    assert.strictEqual(joinAck.ok, false);
    assert.strictEqual(aliceTab1.joinedRooms.has('group:   '), false);

    EventEmitter.prototype.emit.call(aliceTab1, 'group:join', { groupId: 42 });
    await flushAsync();
    assert.ok(aliceTab1.emitted.some((e) => e.event === 'group:error'));

    // Non-member rejected on group:join (with ack)
    aliceTab1.emitted = [];
    let nonMemberAck = null;
    EventEmitter.prototype.emit.call(aliceTab1, 'group:join', { groupId: 'group-secret' }, (res) => {
      nonMemberAck = res;
    });
    await flushAsync();
    assert.strictEqual(nonMemberAck.ok, false);
    assert.strictEqual(aliceTab1.joinedRooms.has('group:group-secret'), false);
    assert.deepStrictEqual(getOnlineUserIds('group-secret'), []);

    // Non-member rejected on group:join (without ack -> emits group:error)
    EventEmitter.prototype.emit.call(aliceTab1, 'group:join', { groupId: 'group-secret' });
    await flushAsync();
    assert.ok(aliceTab1.emitted.some((e) => e.event === 'group:error'));

    // Non-member rejected on group:typing
    aliceTab1.emitted = [];
    aliceTab1.roomBroadcasts = [];
    EventEmitter.prototype.emit.call(aliceTab1, 'group:typing', {
      groupId: 'group-secret',
      userId: 'spoofed-user',
      isTyping: true,
    });
    await flushAsync();
    assert.ok(aliceTab1.emitted.some((e) => e.event === 'group:error'));
    assert.strictEqual(aliceTab1.roomBroadcasts.length, 0);

    // Non-member rejected on group:mark_read
    aliceTab1.emitted = [];
    const updatesBefore = state.updateCalls.length;
    EventEmitter.prototype.emit.call(aliceTab1, 'group:mark_read', { groupId: 'group-secret' });
    await flushAsync();
    assert.ok(aliceTab1.emitted.some((e) => e.event === 'group:error'));
    assert.strictEqual(state.updateCalls.length, updatesBefore);

    // Valid member joins group1 (tab 1)
    emittedToRooms.length = 0;
    let memberJoinAck1 = null;
    EventEmitter.prototype.emit.call(aliceTab1, 'group:join', { groupId: 'group1' }, (res) => {
      memberJoinAck1 = res;
    });
    await flushAsync();
    assert.deepStrictEqual(memberJoinAck1, { ok: true, onlineUserIds: ['userA'] });
    assert.ok(aliceTab1.joinedRooms.has('group:group1'));
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userA']);
    assert.deepStrictEqual(emittedToRooms, [
      { room: 'group:group1', event: 'group:presence', payload: { groupId: 'group1', onlineUserIds: ['userA'] } },
    ]);

    // Valid member joins group1 (tab 2)
    const aliceTab2 = createFakeSocket({ id: 'alice-tab2', token: 'valid-alice' });
    assert.strictEqual(await runMiddlewares(io, aliceTab2), null);
    triggerConnection(io, aliceTab2);
    emittedToRooms.length = 0;
    let memberJoinAck2 = null;
    EventEmitter.prototype.emit.call(aliceTab2, 'group:join', { groupId: 'group1' }, (res) => {
      memberJoinAck2 = res;
    });
    await flushAsync();
    assert.deepStrictEqual(memberJoinAck2, { ok: true, onlineUserIds: ['userA'] });
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userA']);

    // Valid member typing ignores spoofed userId/fullName
    aliceTab1.roomBroadcasts = [];
    EventEmitter.prototype.emit.call(aliceTab1, 'group:typing', {
      groupId: 'group1',
      userId: 'spoofed-user',
      fullName: 'Mallory',
      isTyping: true,
    });
    await flushAsync();
    assert.deepStrictEqual(aliceTab1.roomBroadcasts, [
      {
        room: 'group:group1',
        event: 'group:typing',
        payload: {
          groupId: 'group1',
          userId: 'userA',
          fullName: 'Alice Nguyen',
          isTyping: true,
        },
      },
    ]);

    // Valid member mark_read updates DB for socket.user.id
    EventEmitter.prototype.emit.call(aliceTab1, 'group:mark_read', { groupId: 'group1' });
    await flushAsync();
    assert.strictEqual(state.updateCalls.length, updatesBefore + 1);
    assert.deepStrictEqual(state.updateCalls[updatesBefore].where, {
      groupId_userId: { groupId: 'group1', userId: 'userA' },
    });
    assert.ok(state.updateCalls[updatesBefore].data.lastReadAt instanceof Date);

    // Invalid groupId on group:leave returns ok: false
    let badLeaveAck = null;
    EventEmitter.prototype.emit.call(aliceTab1, 'group:leave', { groupId: '' }, (res) => {
      badLeaveAck = res;
    });
    await flushAsync();
    assert.strictEqual(badLeaveAck.ok, false);

    // Disconnecting tab 1 keeps userA online (tab 2 still connected)
    emittedToRooms.length = 0;
    EventEmitter.prototype.emit.call(aliceTab1, 'disconnect');
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userA']);
    assert.strictEqual(emittedToRooms.length, 0);

    // Leaving group1 on tab 2 removes userA and emits updated presence
    let leaveAck = null;
    EventEmitter.prototype.emit.call(aliceTab2, 'group:leave', { groupId: 'group1' }, (res) => {
      leaveAck = res;
    });
    await flushAsync();
    assert.deepStrictEqual(leaveAck, { ok: true });
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);
    assert.deepStrictEqual(emittedToRooms, [
      { room: 'group:group1', event: 'group:presence', payload: { groupId: 'group1', onlineUserIds: [] } },
    ]);

    // Also test disconnect removing last tab emits group:presence
    EventEmitter.prototype.emit.call(aliceTab2, 'group:join', { groupId: 'group1' });
    await flushAsync();
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userA']);
    emittedToRooms.length = 0;
    EventEmitter.prototype.emit.call(aliceTab2, 'disconnect');
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);
    assert.deepStrictEqual(emittedToRooms, [
      { room: 'group:group1', event: 'group:presence', payload: { groupId: 'group1', onlineUserIds: [] } },
    ]);

    // ─── 4. Async group:join vs. sync group:leave race tests ─────────────────
    const createDeferred = () => {
      let resolve;
      const promise = new Promise((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const raceSocket = createFakeSocket({ id: 'alice-race', token: 'valid-alice' });
    assert.strictEqual(await runMiddlewares(io, raceSocket), null);
    triggerConnection(io, raceSocket);

    // Case A: group:leave arrives while group:join is awaiting verifyMembership
    const deferredJoinA = createDeferred();
    state.findUniqueOverride = () => deferredJoinA.promise;
    emittedToRooms.length = 0;
    raceSocket.emitted = [];

    let raceJoinAckA = null;
    let raceLeaveAckA = null;
    EventEmitter.prototype.emit.call(raceSocket, 'group:join', { groupId: 'group1' }, (res) => {
      raceJoinAckA = res;
    });
    EventEmitter.prototype.emit.call(raceSocket, 'group:leave', { groupId: 'group1' }, (res) => {
      raceLeaveAckA = res;
    });
    assert.deepStrictEqual(raceLeaveAckA, { ok: true });

    deferredJoinA.resolve(state.memberships.get('group1:userA'));
    await flushAsync();

    assert.deepStrictEqual(raceJoinAckA, { ok: false, error: 'Join superseded' });
    assert.strictEqual(raceSocket.joinedRooms.has('group:group1'), false);
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);
    assert.strictEqual(emittedToRooms.length, 0);
    assert.strictEqual(raceSocket.emitted.length, 0);

    // Case B: join #1 -> leave -> join #2 where join #1 resolves after join #2
    const pendingJoins = [createDeferred(), createDeferred()];
    let pendingIndex = 0;
    state.findUniqueOverride = () => pendingJoins[pendingIndex++].promise;
    emittedToRooms.length = 0;
    raceSocket.emitted = [];

    let join1Ack = null;
    let join2Ack = null;
    EventEmitter.prototype.emit.call(raceSocket, 'group:join', { groupId: 'group1' }, (res) => {
      join1Ack = res;
    });
    EventEmitter.prototype.emit.call(raceSocket, 'group:leave', { groupId: 'group1' });
    EventEmitter.prototype.emit.call(raceSocket, 'group:join', { groupId: 'group1' }, (res) => {
      join2Ack = res;
    });

    pendingJoins[1].resolve(state.memberships.get('group1:userA'));
    await flushAsync();
    assert.deepStrictEqual(join2Ack, { ok: true, onlineUserIds: ['userA'] });
    assert.ok(raceSocket.joinedRooms.has('group:group1'));
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userA']);
    assert.strictEqual(emittedToRooms.length, 1);

    pendingJoins[0].resolve(state.memberships.get('group1:userA'));
    await flushAsync();
    assert.deepStrictEqual(join1Ack, { ok: false, error: 'Join superseded' });
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userA']);
    assert.strictEqual(emittedToRooms.length, 1);
    assert.strictEqual(raceSocket.emitted.length, 0);

    // Case C: leaving group2 does not cancel an in-flight join to group1
    EventEmitter.prototype.emit.call(raceSocket, 'group:leave', { groupId: 'group1' });
    emittedToRooms.length = 0;
    const deferredGroup1 = createDeferred();
    state.findUniqueOverride = () => deferredGroup1.promise;
    let unaffectedAck = null;
    EventEmitter.prototype.emit.call(raceSocket, 'group:join', { groupId: 'group1' }, (res) => {
      unaffectedAck = res;
    });
    EventEmitter.prototype.emit.call(raceSocket, 'group:leave', { groupId: 'group2' });
    deferredGroup1.resolve(state.memberships.get('group1:userA'));
    await flushAsync();
    assert.deepStrictEqual(unaffectedAck, { ok: true, onlineUserIds: ['userA'] });
    assert.ok(raceSocket.joinedRooms.has('group:group1'));
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userA']);

    state.findUniqueOverride = null;
    EventEmitter.prototype.emit.call(raceSocket, 'disconnect');
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);

    // ─── 5. Room eviction helpers (evictUserFromGroup / evictAllFromGroup) ────
    const socketsLeaveCalls = [];
    const originalIn = io.in.bind(io);
    io.in = (sourceRoom) => {
      const target = originalIn(sourceRoom);
      return {
        ...target,
        socketsLeave: (roomToLeave) => {
          socketsLeaveCalls.push({ sourceRoom, roomToLeave });
          return target.socketsLeave(roomToLeave);
        },
      };
    };

    state.users.set('userB', {
      id: 'userB',
      fullName: 'Bob Tran',
      email: 'bob@example.com',
      role: 'user',
      avatar: null,
      isActive: true,
    });
    state.memberships.set('group1:userB', {
      id: 'gm2',
      groupId: 'group1',
      userId: 'userB',
      role: 'member',
    });
    state.memberships.set('group2:userA', {
      id: 'gm3',
      groupId: 'group2',
      userId: 'userA',
      role: 'member',
    });

    const evictAlice1 = createFakeSocket({ id: 'evict-a1', token: 'valid-alice' });
    const evictAlice2 = createFakeSocket({ id: 'evict-a2', token: 'valid-alice' });
    const evictBob = createFakeSocket({ id: 'evict-b1', token: 'valid-bob' });
    assert.strictEqual(await runMiddlewares(io, evictAlice1), null);
    assert.strictEqual(await runMiddlewares(io, evictAlice2), null);
    assert.strictEqual(await runMiddlewares(io, evictBob), null);
    triggerConnection(io, evictAlice1);
    triggerConnection(io, evictAlice2);
    triggerConnection(io, evictBob);

    EventEmitter.prototype.emit.call(evictAlice1, 'group:join', { groupId: 'group1' });
    EventEmitter.prototype.emit.call(evictAlice2, 'group:join', { groupId: 'group1' });
    EventEmitter.prototype.emit.call(evictAlice1, 'group:join', { groupId: 'group2' });
    EventEmitter.prototype.emit.call(evictBob, 'group:join', { groupId: 'group1' });
    await flushAsync();
    assert.deepStrictEqual(getOnlineUserIds('group1').sort(), ['userA', 'userB']);
    assert.deepStrictEqual(getOnlineUserIds('group2'), ['userA']);

    // Evict userA from group1 -> removes presence, leaves room, broadcasts updated presence, keeps group2
    emittedToRooms.length = 0;
    socketsLeaveCalls.length = 0;
    evictUserFromGroup('group1', 'userA');
    assert.deepStrictEqual(socketsLeaveCalls, [
      { sourceRoom: 'user:userA', roomToLeave: 'group:group1' },
    ]);
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userB']);
    assert.deepStrictEqual(getOnlineUserIds('group2'), ['userA']);
    assert.deepStrictEqual(emittedToRooms, [
      {
        room: 'group:group1',
        event: 'group:presence',
        payload: { groupId: 'group1', onlineUserIds: ['userB'] },
      },
    ]);

    // Evicting an already-offline user still invokes socketsLeave without redundant presence broadcast
    emittedToRooms.length = 0;
    socketsLeaveCalls.length = 0;
    evictUserFromGroup('group1', 'userA');
    assert.deepStrictEqual(socketsLeaveCalls, [
      { sourceRoom: 'user:userA', roomToLeave: 'group:group1' },
    ]);
    assert.strictEqual(emittedToRooms.length, 0);

    // Invalid inputs are safe no-ops
    socketsLeaveCalls.length = 0;
    evictUserFromGroup('   ', 'userA');
    evictUserFromGroup('group1', '');
    evictAllFromGroup('');
    assert.strictEqual(socketsLeaveCalls.length, 0);

    // Evict all from group1 -> clears presence for group1 only and calls socketsLeave on group room
    evictAllFromGroup('group1');
    assert.deepStrictEqual(socketsLeaveCalls, [
      { sourceRoom: 'group:group1', roomToLeave: 'group:group1' },
    ]);
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);
    assert.deepStrictEqual(getOnlineUserIds('group2'), ['userA']);

    EventEmitter.prototype.emit.call(evictAlice1, 'disconnect');
    EventEmitter.prototype.emit.call(evictAlice2, 'disconnect');
    EventEmitter.prototype.emit.call(evictBob, 'disconnect');

    // ─── 6. Async group:join vs. eviction race tests ─────────────────────────
    const evictRaceSocket = createFakeSocket({ id: 'alice-evict-race', token: 'valid-alice' });
    assert.strictEqual(await runMiddlewares(io, evictRaceSocket), null);
    triggerConnection(io, evictRaceSocket);

    // Case A: evictUserFromGroup runs while group:join awaits verifyMembership
    const deferredEvictUser = createDeferred();
    state.findUniqueOverride = () => deferredEvictUser.promise;
    emittedToRooms.length = 0;
    evictRaceSocket.emitted = [];

    let evictUserJoinAck = null;
    EventEmitter.prototype.emit.call(
      evictRaceSocket,
      'group:join',
      { groupId: 'group1' },
      (res) => {
        evictUserJoinAck = res;
      }
    );
    evictUserFromGroup('group1', 'userA');
    deferredEvictUser.resolve(state.memberships.get('group1:userA'));
    await flushAsync();

    assert.deepStrictEqual(evictUserJoinAck, {
      ok: false,
      error: 'Not a member of this group',
    });
    assert.strictEqual(evictRaceSocket.joinedRooms.has('group:group1'), false);
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);
    assert.strictEqual(emittedToRooms.length, 0);

    // Case B: evictAllFromGroup runs while group:join awaits verifyMembership
    const deferredEvictAll = createDeferred();
    state.findUniqueOverride = () => deferredEvictAll.promise;
    emittedToRooms.length = 0;
    evictRaceSocket.emitted = [];

    let evictAllJoinAck = null;
    EventEmitter.prototype.emit.call(
      evictRaceSocket,
      'group:join',
      { groupId: 'group1' },
      (res) => {
        evictAllJoinAck = res;
      }
    );
    evictAllFromGroup('group1');
    deferredEvictAll.resolve(state.memberships.get('group1:userA'));
    await flushAsync();

    assert.deepStrictEqual(evictAllJoinAck, {
      ok: false,
      error: 'Not a member of this group',
    });
    assert.strictEqual(evictRaceSocket.joinedRooms.has('group:group1'), false);
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);
    assert.strictEqual(emittedToRooms.length, 0);

    // Case C: a new group:join started after eviction completes succeeds normally
    state.findUniqueOverride = null;
    let rejoinAfterEvictAck = null;
    EventEmitter.prototype.emit.call(
      evictRaceSocket,
      'group:join',
      { groupId: 'group1' },
      (res) => {
        rejoinAfterEvictAck = res;
      }
    );
    await flushAsync();
    assert.deepStrictEqual(rejoinAfterEvictAck, { ok: true, onlineUserIds: ['userA'] });
    assert.ok(evictRaceSocket.joinedRooms.has('group:group1'));
    assert.deepStrictEqual(getOnlineUserIds('group1'), ['userA']);

    EventEmitter.prototype.emit.call(evictRaceSocket, 'disconnect');
    assert.deepStrictEqual(getOnlineUserIds('group1'), []);

    console.log('PASS: socket.presence.test.js');
  } finally {
    if (io) {
      await new Promise((resolve) => io.close(resolve));
    }
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    if (originalDbCache) require.cache[dbModulePath] = originalDbCache;
    else delete require.cache[dbModulePath];
    if (originalJwtCache) require.cache[jwtModulePath] = originalJwtCache;
    else delete require.cache[jwtModulePath];
  }
}

runTests().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
