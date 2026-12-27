const { Server } = require('socket.io');
const { verifyToken } = require('../utils/jwt');
const prisma = require('./database');
const logger = require('../utils/logger');

/**
 * Tracks online presence per group with multi-tab support:
 * Map<groupId, Map<userId, Set<socketId>>>
 */
class PresenceTracker {
  constructor() {
    this.groups = new Map();
  }

  /**
   * Add a socket connection for a user in a group.
   * @param {string} groupId
   * @param {string} userId
   * @param {string} socketId
   * @returns {boolean} true if the user transitioned from offline to online in this group
   */
  add(groupId, userId, socketId) {
    let groupMap = this.groups.get(groupId);
    if (!groupMap) {
      groupMap = new Map();
      this.groups.set(groupId, groupMap);
    }

    let socketSet = groupMap.get(userId);
    if (!socketSet) {
      socketSet = new Set();
      groupMap.set(userId, socketSet);
    }

    const wasOffline = socketSet.size === 0;
    socketSet.add(socketId);
    return wasOffline;
  }

  /**
   * Remove a socket connection for a user in a group.
   * @param {string} groupId
   * @param {string} userId
   * @param {string} socketId
   * @returns {boolean} true if the user has no remaining sockets and was removed from the group
   */
  remove(groupId, userId, socketId) {
    const groupMap = this.groups.get(groupId);
    if (!groupMap) return false;

    const socketSet = groupMap.get(userId);
    if (!socketSet || !socketSet.delete(socketId)) return false;

    if (socketSet.size === 0) {
      groupMap.delete(userId);
      if (groupMap.size === 0) {
        this.groups.delete(groupId);
      }
      return true;
    }

    return false;
  }

  /**
   * Remove a socket from all groups it is tracked in (used on disconnect).
   * @param {string} socketId
   * @param {string} [userId]
   * @returns {string[]} group IDs where a user went offline
   */
  removeSocket(socketId, userId) {
    const affectedGroupIds = [];

    for (const [groupId, groupMap] of this.groups.entries()) {
      let groupChanged = false;

      if (userId !== undefined) {
        const socketSet = groupMap.get(userId);
        if (socketSet && socketSet.delete(socketId) && socketSet.size === 0) {
          groupMap.delete(userId);
          groupChanged = true;
        }
      } else {
        for (const [uid, socketSet] of groupMap.entries()) {
          if (socketSet.delete(socketId) && socketSet.size === 0) {
            groupMap.delete(uid);
            groupChanged = true;
          }
        }
      }

      if (groupMap.size === 0) {
        this.groups.delete(groupId);
      }

      if (groupChanged) {
        affectedGroupIds.push(groupId);
      }
    }

    return affectedGroupIds;
  }

  /**
   * Remove all socket entries for a user from a specific group.
   * @param {string} groupId
   * @param {string} userId
   * @returns {boolean} true if the user was present and removed
   */
  removeUser(groupId, userId) {
    const groupMap = this.groups.get(groupId);
    if (!groupMap || !groupMap.delete(userId)) return false;

    if (groupMap.size === 0) {
      this.groups.delete(groupId);
    }
    return true;
  }

  /**
   * Remove all tracked presence entries for a group.
   * @param {string} groupId
   * @returns {boolean} true if the group existed and was removed
   */
  removeGroup(groupId) {
    return this.groups.delete(groupId);
  }

  /**
   * List distinct online user IDs in a group.
   * @param {string} groupId
   * @returns {string[]}
   */
  getOnlineUserIds(groupId) {
    const groupMap = this.groups.get(groupId);
    return groupMap ? Array.from(groupMap.keys()) : [];
  }

  /**
   * Reset all tracked presence entries.
   */
  clear() {
    this.groups.clear();
  }
}

let ioInstance = null;
const presenceTracker = new PresenceTracker();
let evictionEpoch = 0;
const groupEvictionEpoch = new Map();
const userGroupEvictionEpoch = new Map();

function resetEvictionState() {
  evictionEpoch = 0;
  groupEvictionEpoch.clear();
  userGroupEvictionEpoch.clear();
}

function getGroupEvictionEpoch(groupId) {
  return groupEvictionEpoch.get(groupId) || 0;
}

function getUserGroupEvictionEpoch(groupId, userId) {
  return userGroupEvictionEpoch.get(`${groupId}:${userId}`) || 0;
}

function wasEvictedSince(groupId, userId, preGroupEpoch, preUserEpoch) {
  return (
    getGroupEvictionEpoch(groupId) !== preGroupEpoch ||
    getUserGroupEvictionEpoch(groupId, userId) !== preUserEpoch
  );
}

function isValidGroupId(groupId) {
  return typeof groupId === 'string' && groupId.trim().length > 0;
}

function rejectEvent(socket, cb, message, code = 'GROUP_ERROR') {
  if (typeof cb === 'function') {
    cb({ ok: false, error: message });
  } else {
    socket.emit('group:error', { code, message });
  }
}

async function verifyMembership(groupId, userId) {
  const membership = await prisma.groupMember.findUnique({
    where: {
      groupId_userId: { groupId, userId },
    },
  });
  return Boolean(membership);
}

function broadcastPresence(groupId) {
  if (!ioInstance) return;
  ioInstance.to(`group:${groupId}`).emit('group:presence', {
    groupId,
    onlineUserIds: presenceTracker.getOnlineUserIds(groupId),
  });
}

/**
 * Initialize Socket.IO server on an existing Node HTTP server.
 * @param {import('http').Server} httpServer
 * @returns {Server}
 */
function initSocket(httpServer) {
  presenceTracker.clear();
  resetEvictionState();

  ioInstance = new Server(httpServer, {
    cors: {
      origin: process.env.NODE_ENV === 'production' ? process.env.FRONTEND_URL : '*',
      credentials: true,
    },
  });

  // Authenticate every socket handshake via JWT and verify active DB user
  ioInstance.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token || typeof token !== 'string') {
        return next(new Error('Authentication token required'));
      }

      const decoded = verifyToken(token);
      if (!decoded || typeof decoded.id !== 'string' || !decoded.id.trim()) {
        return next(new Error('Invalid token payload'));
      }

      const user = await prisma.user.findUnique({
        where: { id: decoded.id },
        select: {
          id: true,
          fullName: true,
          email: true,
          role: true,
          avatar: true,
          isActive: true,
        },
      });

      if (!user || user.isActive !== true) {
        return next(new Error('User not found or inactive'));
      }

      socket.user = {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        avatar: user.avatar,
      };

      return next();
    } catch (err) {
      logger.warn('[Socket] Handshake authentication failed:', err.message);
      const message = err?.statusCode === 401 ? err.message : 'Authentication failed';
      return next(new Error(message));
    }
  });

  ioInstance.on('connection', (socket) => {
    if (!socket.user?.id) {
      socket.disconnect?.(true);
      return;
    }

    // Automatically subscribe user to their personal notification room
    socket.join(`user:${socket.user.id}`);

    // Per-group operation sequence to prevent async join vs. sync leave races
    const groupOpSeq = new Map();
    const nextGroupOpSeq = (groupId) => {
      const nextSeq = (groupOpSeq.get(groupId) || 0) + 1;
      groupOpSeq.set(groupId, nextSeq);
      return nextSeq;
    };

    socket.on('group:join', async (payload, cb) => {
      const rawGroupId = payload?.groupId;
      if (!isValidGroupId(rawGroupId)) {
        rejectEvent(socket, cb, 'Invalid groupId', 'INVALID_GROUP_ID');
        return;
      }

      const groupId = rawGroupId.trim();
      const joinSeq = nextGroupOpSeq(groupId);
      const preGroupEvictionEpoch = getGroupEvictionEpoch(groupId);
      const preUserEvictionEpoch = getUserGroupEvictionEpoch(groupId, socket.user.id);
      try {
        const isMember = await verifyMembership(groupId, socket.user.id);
        if (socket.disconnected || groupOpSeq.get(groupId) !== joinSeq) {
          if (typeof cb === 'function') {
            cb({ ok: false, error: 'Join superseded' });
          }
          return;
        }

        if (
          wasEvictedSince(
            groupId,
            socket.user.id,
            preGroupEvictionEpoch,
            preUserEvictionEpoch
          )
        ) {
          rejectEvent(socket, cb, 'Not a member of this group', 'FORBIDDEN');
          return;
        }

        if (!isMember) {
          rejectEvent(socket, cb, 'Not a member of this group', 'FORBIDDEN');
          return;
        }

        socket.join(`group:${groupId}`);
        presenceTracker.add(groupId, socket.user.id, socket.id);

        const onlineUserIds = presenceTracker.getOnlineUserIds(groupId);
        ioInstance.to(`group:${groupId}`).emit('group:presence', {
          groupId,
          onlineUserIds,
        });

        if (typeof cb === 'function') {
          cb({ ok: true, onlineUserIds });
        }
      } catch (err) {
        logger.error('[Socket] group:join error:', err.message);
        if (!socket.disconnected && groupOpSeq.get(groupId) === joinSeq) {
          if (
            wasEvictedSince(
              groupId,
              socket.user.id,
              preGroupEvictionEpoch,
              preUserEvictionEpoch
            )
          ) {
            rejectEvent(socket, cb, 'Not a member of this group', 'FORBIDDEN');
          } else {
            rejectEvent(socket, cb, 'Failed to join group', 'INTERNAL_ERROR');
          }
        } else if (typeof cb === 'function') {
          cb({ ok: false, error: 'Join superseded' });
        }
      }
    });

    socket.on('group:leave', (payload, cb) => {
      const rawGroupId = payload?.groupId;
      if (!isValidGroupId(rawGroupId)) {
        rejectEvent(socket, cb, 'Invalid groupId', 'INVALID_GROUP_ID');
        return;
      }

      const groupId = rawGroupId.trim();
      nextGroupOpSeq(groupId);
      socket.leave(`group:${groupId}`);

      const wentOffline = presenceTracker.remove(groupId, socket.user.id, socket.id);
      if (wentOffline) {
        broadcastPresence(groupId);
      }

      if (typeof cb === 'function') {
        cb({ ok: true });
      }
    });

    socket.on('group:typing', async (payload, cb) => {
      const rawGroupId = payload?.groupId;
      if (!isValidGroupId(rawGroupId)) {
        rejectEvent(socket, cb, 'Invalid groupId', 'INVALID_GROUP_ID');
        return;
      }

      const groupId = rawGroupId.trim();
      try {
        const isMember = await verifyMembership(groupId, socket.user.id);
        if (!isMember) {
          rejectEvent(socket, cb, 'Not a member of this group', 'FORBIDDEN');
          return;
        }

        socket.to(`group:${groupId}`).emit('group:typing', {
          groupId,
          userId: socket.user.id,
          fullName: socket.user.fullName,
          isTyping: Boolean(payload?.isTyping),
        });
      } catch (err) {
        logger.error('[Socket] group:typing error:', err.message);
        rejectEvent(socket, cb, 'Failed to broadcast typing status', 'INTERNAL_ERROR');
      }
    });

    socket.on('group:mark_read', async (payload, cb) => {
      const rawGroupId = payload?.groupId;
      if (!isValidGroupId(rawGroupId)) {
        rejectEvent(socket, cb, 'Invalid groupId', 'INVALID_GROUP_ID');
        return;
      }

      const groupId = rawGroupId.trim();
      try {
        const isMember = await verifyMembership(groupId, socket.user.id);
        if (!isMember) {
          rejectEvent(socket, cb, 'Not a member of this group', 'FORBIDDEN');
          return;
        }

        await prisma.groupMember.update({
          where: {
            groupId_userId: { groupId, userId: socket.user.id },
          },
          data: { lastReadAt: new Date() },
        });

        if (typeof cb === 'function') {
          cb({ ok: true });
        }
      } catch (err) {
        logger.error('[Socket] group:mark_read error:', err.message);
        rejectEvent(socket, cb, 'Failed to mark group as read', 'INTERNAL_ERROR');
      }
    });

    socket.on('disconnect', () => {
      groupOpSeq.clear();
      const affectedGroupIds = presenceTracker.removeSocket(socket.id, socket.user.id);
      for (const groupId of affectedGroupIds) {
        broadcastPresence(groupId);
      }
    });
  });

  logger.info('[Socket] Socket.IO server initialized.');
  return ioInstance;
}

/**
 * Get the initialized Socket.IO server instance.
 * @returns {Server | null}
 */
function getIO() {
  return ioInstance;
}

/**
 * Emit an event to all members currently connected to a group room.
 * @param {string} groupId
 * @param {string} event
 * @param {any} payload
 */
function emitToGroup(groupId, event, payload) {
  if (!ioInstance || !isValidGroupId(groupId)) return;
  ioInstance.to(`group:${groupId.trim()}`).emit(event, payload);
}

/**
 * Emit an event to all connected sockets for a specific user.
 * @param {string} userId
 * @param {string} event
 * @param {any} payload
 */
function emitToUser(userId, event, payload) {
  if (!ioInstance || typeof userId !== 'string' || !userId.trim()) return;
  ioInstance.to(`user:${userId.trim()}`).emit(event, payload);
}

/**
 * Force all connected sockets for a user to leave a group room, remove them
 * from presence tracking, and broadcast updated presence if they were online.
 * @param {string} groupId
 * @param {string} userId
 */
function evictUserFromGroup(groupId, userId) {
  if (!isValidGroupId(groupId) || typeof userId !== 'string' || !userId.trim()) return;
  const cleanGroupId = groupId.trim();
  const cleanUserId = userId.trim();

  userGroupEvictionEpoch.set(`${cleanGroupId}:${cleanUserId}`, ++evictionEpoch);
  const wasOnline = presenceTracker.removeUser(cleanGroupId, cleanUserId);

  if (ioInstance) {
    ioInstance.in(`user:${cleanUserId}`).socketsLeave(`group:${cleanGroupId}`);
    if (wasOnline) {
      broadcastPresence(cleanGroupId);
    }
  }
}

/**
 * Force all connected sockets to leave a deleted group room and clear its presence.
 * @param {string} groupId
 */
function evictAllFromGroup(groupId) {
  if (!isValidGroupId(groupId)) return;
  const cleanGroupId = groupId.trim();

  groupEvictionEpoch.set(cleanGroupId, ++evictionEpoch);
  presenceTracker.removeGroup(cleanGroupId);

  if (ioInstance) {
    ioInstance.in(`group:${cleanGroupId}`).socketsLeave(`group:${cleanGroupId}`);
  }
}

/**
 * Get the list of distinct user IDs currently online in a group.
 * @param {string} groupId
 * @returns {string[]}
 */
function getOnlineUserIds(groupId) {
  return presenceTracker.getOnlineUserIds(groupId);
}

module.exports = {
  initSocket,
  getIO,
  emitToGroup,
  emitToUser,
  evictUserFromGroup,
  evictAllFromGroup,
  getOnlineUserIds,
  PresenceTracker,
};
