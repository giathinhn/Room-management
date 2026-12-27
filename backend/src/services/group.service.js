const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const groupRepository = require('../repositories/group.repository');
const notificationService = require('./notification.service');
const emailService = require('./email.service');
const {
  emitToGroup,
  emitToUser,
  evictUserFromGroup,
  evictAllFromGroup,
  getOnlineUserIds,
} = require('../config/socket');
const { GROUP_DOCS_DIR } = require('../middlewares/upload.middleware');
const ApiError = require('../utils/ApiError');
const logger = require('../utils/logger');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESOLVED_GROUP_DOCS_DIR = path.resolve(GROUP_DOCS_DIR);
const MEMBER_USER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  avatar: true,
  department: true,
  role: true,
};

/**
 * Validate a UUID string and throw 400 ApiError if malformed.
 * @param {string} value
 * @param {string} label
 * @returns {string}
 */
function assertUuid(value, label = 'ID') {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw ApiError.badRequest(`Invalid ${label}`);
  }
  return value.trim();
}

/**
 * Strip internal server disk filename (`storedName`) before exposing a document object.
 * @param {object|null|undefined} doc
 */
function sanitizeDocument(doc) {
  if (!doc) return doc;
  const { storedName: _storedName, ...safeDoc } = doc;
  return safeDoc;
}

/**
 * Strip internal `storedName` from any document attached to a group message.
 * @param {object|null|undefined} msg
 */
function sanitizeMessage(msg) {
  if (!msg) return msg;
  if (!msg.document) return msg;
  return {
    ...msg,
    document: sanitizeDocument(msg.document),
  };
}

/**
 * Safely decode Multer latin1-encoded UTF-8 filename, strip path separators and
 * control characters, and clamp to 255 characters preserving extension.
 * @param {string} rawName
 * @returns {string}
 */
function sanitizeOriginalFilename(rawName) {
  if (typeof rawName !== 'string') return 'document';
  let decoded = rawName;
  // Busboy/Multer decodes multipart header filenames as latin1 by default.
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7F]/.test(rawName) && !/[^\x00-\xFF]/.test(rawName)) {
    const candidate = Buffer.from(rawName, 'latin1').toString('utf8');
    if (!candidate.includes('\uFFFD')) {
      decoded = candidate;
    }
  }
  const base = path.basename(decoded.replace(/[/\\]/g, '_'));
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!cleaned) return 'document';
  if (cleaned.length <= 255) return cleaned;
  const ext = path.extname(cleaned);
  const maxBase = Math.max(1, 255 - ext.length);
  return `${cleaned.slice(0, maxBase)}${ext}`;
}

/**
 * Resolve a stored document filename strictly inside GROUP_DOCS_DIR.
 * @param {string} storedName
 * @returns {string}
 */
function resolveStoredDocumentPath(storedName) {
  if (typeof storedName !== 'string' || !storedName.trim()) {
    throw ApiError.notFound('Document file not found on server');
  }
  const safeBase = path.basename(storedName);
  const resolvedPath = path.resolve(GROUP_DOCS_DIR, safeBase);
  if (!resolvedPath.startsWith(RESOLVED_GROUP_DOCS_DIR + path.sep)) {
    throw ApiError.notFound('Document file not found on server');
  }
  return resolvedPath;
}

/**
 * Best-effort removal of a stored group document file from disk.
 * Logs warnings/errors without crashing the caller.
 * @param {string} storedName
 */
async function unlinkStoredFile(storedName) {
  if (typeof storedName !== 'string' || !storedName.trim()) return;
  try {
    const filePath = resolveStoredDocumentPath(storedName);
    await fs.promises.unlink(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      logger.warn(`[GroupService] Failed to unlink file "${storedName}":`, err.message);
    }
  }
}

/**
 * Best-effort removal of multiple stored group document files from disk.
 * @param {Array<{ storedName: string }>} documents
 */
async function unlinkStoredFiles(documents) {
  if (!Array.isArray(documents) || documents.length === 0) return;
  await Promise.allSettled(documents.map((doc) => unlinkStoredFile(doc.storedName)));
}

/**
 * Format a booking time window in Vietnamese Asia/Ho_Chi_Minh timezone.
 * @param {object} booking
 * @returns {string}
 */
function formatBookingWindow(booking) {
  if (!booking?.startTime) return '';
  try {
    const start = new Date(booking.startTime);
    const end = booking.endTime ? new Date(booking.endTime) : null;
    if (Number.isNaN(start.getTime())) return '';

    const timeFmt = new Intl.DateTimeFormat('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Ho_Chi_Minh',
    });
    const dateFmt = new Intl.DateTimeFormat('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'Asia/Ho_Chi_Minh',
    });

    const startStr = timeFmt.format(start);
    const dateStr = dateFmt.format(start);
    if (end && !Number.isNaN(end.getTime())) {
      return `${startStr}–${timeFmt.format(end)} ngày ${dateStr}`;
    }
    return `${startStr} ngày ${dateStr}`;
  } catch {
    return '';
  }
}

/**
 * Group service — business logic, membership/RBAC enforcement, file lifecycle,
 * Socket.IO broadcasts, and meeting notification hooks.
 */
const groupService = {
  /**
   * Ensure a group exists and the user is a member; throws 404 if group does
   * not exist or 403 if the user is not a member.
   * @param {string} groupId
   * @param {string} userId
   */
  async ensureMember(groupId, userId) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const membership = await groupRepository.findMembership(validGroupId, userId);
    if (membership) return membership;

    const group = await groupRepository.findByIdWithDetails(validGroupId);
    if (!group) {
      throw ApiError.notFound('Group not found');
    }
    throw ApiError.forbidden('You are not a member of this group');
  },

  /**
   * List all groups the current user belongs to.
   * @param {string} userId
   */
  async listUserGroups(userId) {
    const groups = await groupRepository.findUserGroups(userId);
    return groups.map((group) => ({
      ...group,
      lastMessage: sanitizeMessage(group.lastMessage),
    }));
  },

  /**
   * Search active users by name/email, optionally excluding members of a group.
   * @param {string} [q]
   * @param {string} [excludeGroupId]
   */
  async searchUsers(q, excludeGroupId) {
    const trimmedExclude =
      typeof excludeGroupId === 'string' && excludeGroupId.trim()
        ? assertUuid(excludeGroupId, 'excludeGroupId')
        : undefined;
    return groupRepository.searchActiveUsers(q, trimmedExclude);
  },

  /**
   * Create a new group; creator becomes `owner`, optional valid members added and notified.
   * @param {string} creatorId
   * @param {{ name: string, description?: string | null, memberIds?: string[] }} payload
   */
  async createGroup(creatorId, payload) {
    const group = await groupRepository.createGroup({
      name: payload.name,
      description: payload.description ?? null,
      createdById: creatorId,
      memberIds: payload.memberIds || [],
    });

    const addedMembers = (group.members || []).filter((m) => m.userId !== creatorId);
    if (addedMembers.length > 0) {
      const actorName = group.creator?.fullName || 'Một thành viên';
      const title = `Bạn được thêm vào nhóm "${group.name}"`;
      const message = `${actorName} đã thêm bạn vào nhóm "${group.name}".`;

      await Promise.allSettled(
        addedMembers.map((member) =>
          notificationService
            .createNotification(member.userId, 'group_added', title, message, null)
            .catch((err) => {
              logger.error(
                `[GroupService] Failed to notify added user ${member.userId}:`,
                err.message
              );
            })
        )
      );

      for (const member of addedMembers) {
        emitToUser(member.userId, 'group:members_updated', { groupId: group.id });
      }
    }

    return group;
  },

  /**
   * Get full group details including members, pinned messages, upcoming bookings count,
   * and currently online user IDs (member-only).
   * @param {string} groupId
   * @param {string} userId
   */
  async getGroupById(groupId, userId) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const group = await groupRepository.findByIdWithDetails(validGroupId);
    if (!group) {
      throw ApiError.notFound('Group not found');
    }

    const membership = (group.members || []).find((m) => m.userId === userId);
    if (!membership) {
      throw ApiError.forbidden('You are not a member of this group');
    }

    return {
      ...group,
      currentUserRole: membership.role,
      pinnedMessages: (group.pinnedMessages || []).map(sanitizeMessage),
      onlineUserIds: getOnlineUserIds(validGroupId),
    };
  },

  /**
   * Update group name and/or description (group owner only).
   * @param {string} groupId
   * @param {string} userId
   * @param {{ name?: string, description?: string | null }} payload
   */
  async updateGroup(groupId, userId, payload) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const membership = await this.ensureMember(validGroupId, userId);
    if (membership.role !== 'owner') {
      throw ApiError.forbidden('Only group owners can update this group');
    }

    const updateData = {};
    if (payload.name !== undefined) updateData.name = payload.name;
    if (payload.description !== undefined) updateData.description = payload.description;

    if (Object.keys(updateData).length === 0) {
      const group = await groupRepository.findByIdWithDetails(validGroupId);
      if (!group) {
        throw ApiError.notFound('Group not found');
      }
      return {
        ...group,
        currentUserRole: membership.role,
        pinnedMessages: (group.pinnedMessages || []).map(sanitizeMessage),
        onlineUserIds: getOnlineUserIds(validGroupId),
      };
    }

    const updated = await groupRepository.updateGroup(validGroupId, updateData);
    emitToGroup(validGroupId, 'group:members_updated', { groupId: validGroupId });
    return updated;
  },

  /**
   * Delete a group and unlink all stored document files (group owner or system admin).
   * @param {string} groupId
   * @param {{ id: string, role: string }} user
   */
  async deleteGroup(groupId, user) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const group = await groupRepository.findByIdWithDetails(validGroupId);
    if (!group) {
      throw ApiError.notFound('Group not found');
    }

    const membership = (group.members || []).find((m) => m.userId === user.id);
    if (user.role !== 'admin' && membership?.role !== 'owner') {
      throw ApiError.forbidden('Only group owners or system admins can delete this group');
    }

    const documents = await groupRepository.getDocuments(validGroupId);
    await groupRepository.deleteGroup(validGroupId);
    await unlinkStoredFiles(documents);

    emitToGroup(validGroupId, 'group:members_updated', {
      groupId: validGroupId,
      deleted: true,
    });
    evictAllFromGroup(validGroupId);

    return { groupId: validGroupId, deleted: true };
  },

  /**
   * Add active user(s) to a group (group owner only).
   * @param {string} groupId
   * @param {string} callerId
   * @param {string[]} userIds
   */
  async addMembers(groupId, callerId, userIds) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const membership = await this.ensureMember(validGroupId, callerId);
    if (membership.role !== 'owner') {
      throw ApiError.forbidden('Only group owners can add members');
    }

    const { addedUserIds, count } = await groupRepository.addMembers(validGroupId, userIds);
    const members = await groupRepository.getMembers(validGroupId);

    if (addedUserIds.length > 0) {
      const group = await groupRepository.findByIdWithDetails(validGroupId);
      const groupName = group?.name || 'nhóm';
      const actorName = membership.user?.fullName || 'Một thành viên';
      const title = `Bạn được thêm vào nhóm "${groupName}"`;
      const message = `${actorName} đã thêm bạn vào nhóm "${groupName}".`;

      await Promise.allSettled(
        addedUserIds.map((uid) =>
          notificationService
            .createNotification(uid, 'group_added', title, message, null)
            .catch((err) => {
              logger.error(`[GroupService] Failed to notify added user ${uid}:`, err.message);
            })
        )
      );

      emitToGroup(validGroupId, 'group:members_updated', { groupId: validGroupId });
      for (const uid of addedUserIds) {
        emitToUser(uid, 'group:members_updated', { groupId: validGroupId });
      }
    }

    return { addedUserIds, count, members };
  },

  /**
   * Update a member's role (group owner only). Runs atomically inside a transaction
   * with a row lock on the group to prevent concurrent demotion of the sole owner.
   * @param {string} groupId
   * @param {string} callerId
   * @param {string} targetUserId
   * @param {'owner' | 'member'} role
   */
  async updateMemberRole(groupId, callerId, targetUserId, role) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const validTargetUserId = assertUuid(targetUserId, 'userId');

    const updated = await prisma.$transaction(async (tx) => {
      const lockedGroups = await tx.$queryRaw`
        SELECT id FROM groups WHERE id = ${validGroupId} FOR UPDATE
      `;
      if (!lockedGroups || lockedGroups.length === 0) {
        throw ApiError.notFound('Group not found');
      }

      const members = await tx.groupMember.findMany({
        where: { groupId: validGroupId },
        orderBy: { joinedAt: 'asc' },
        include: { user: { select: MEMBER_USER_SELECT } },
      });

      const callerMembership = members.find((m) => m.userId === callerId);
      if (!callerMembership) {
        throw ApiError.forbidden('You are not a member of this group');
      }
      if (callerMembership.role !== 'owner') {
        throw ApiError.forbidden('Only group owners can change member roles');
      }

      const targetMembership = members.find((m) => m.userId === validTargetUserId);
      if (!targetMembership) {
        throw ApiError.notFound('Member not found in this group');
      }

      if (targetMembership.role === 'owner' && role === 'member') {
        const ownerCount = members.filter((m) => m.role === 'owner').length;
        if (ownerCount <= 1) {
          throw ApiError.badRequest(
            'Cannot demote the sole owner of the group. Promote another member first.'
          );
        }
      }

      if (targetMembership.role === role) {
        return { record: targetMembership, changed: false };
      }

      const nextRecord = await tx.groupMember.update({
        where: {
          groupId_userId: { groupId: validGroupId, userId: validTargetUserId },
        },
        data: { role },
        include: { user: { select: MEMBER_USER_SELECT } },
      });
      return { record: nextRecord, changed: true };
    });

    if (updated.changed) {
      emitToGroup(validGroupId, 'group:members_updated', { groupId: validGroupId });
    }
    return updated.record;
  },

  /**
   * Remove a member from a group (owner removing others, or any member leaving).
   * Runs atomically inside a transaction with a row lock on the group:
   * - If removing the last member: delete group and unlink stored documents after commit.
   * - If removing the sole owner while others remain: promote earliest-joined member to owner first.
   * Also evicts removed user socket(s) (or all sockets on group delete) from the Socket.IO room.
   * @param {string} groupId
   * @param {string} callerId
   * @param {string} targetUserId
   */
  async removeMember(groupId, callerId, targetUserId) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const validTargetUserId = assertUuid(targetUserId, 'userId');

    const txResult = await prisma.$transaction(async (tx) => {
      const lockedGroups = await tx.$queryRaw`
        SELECT id FROM groups WHERE id = ${validGroupId} FOR UPDATE
      `;
      if (!lockedGroups || lockedGroups.length === 0) {
        throw ApiError.notFound('Group not found');
      }

      const members = await tx.groupMember.findMany({
        where: { groupId: validGroupId },
        orderBy: { joinedAt: 'asc' },
      });

      const callerMembership = members.find((m) => m.userId === callerId);
      if (!callerMembership) {
        throw ApiError.forbidden('You are not a member of this group');
      }
      if (validTargetUserId !== callerId && callerMembership.role !== 'owner') {
        throw ApiError.forbidden('Only group owners can remove other members');
      }

      const targetMembership = members.find((m) => m.userId === validTargetUserId);
      if (!targetMembership) {
        throw ApiError.notFound('Member not found in this group');
      }

      if (members.length <= 1) {
        const documentsToUnlink = await tx.groupDocument.findMany({
          where: { groupId: validGroupId },
          select: { storedName: true },
        });
        await tx.group.delete({ where: { id: validGroupId } });
        return {
          deleted: true,
          promotedUserId: null,
          documentsToUnlink,
        };
      }

      let promotedUserId = null;
      const remainingMembers = members.filter((m) => m.userId !== validTargetUserId);
      const hasRemainingOwner = remainingMembers.some((m) => m.role === 'owner');

      if (!hasRemainingOwner) {
        const nextOwner = remainingMembers[0];
        await tx.groupMember.update({
          where: {
            groupId_userId: { groupId: validGroupId, userId: nextOwner.userId },
          },
          data: { role: 'owner' },
        });
        promotedUserId = nextOwner.userId;
      }

      await tx.groupMember.delete({
        where: {
          groupId_userId: { groupId: validGroupId, userId: validTargetUserId },
        },
      });

      return {
        deleted: false,
        promotedUserId,
        documentsToUnlink: [],
      };
    });

    if (txResult.deleted) {
      await unlinkStoredFiles(txResult.documentsToUnlink);
      emitToGroup(validGroupId, 'group:members_updated', {
        groupId: validGroupId,
        deleted: true,
      });
      emitToUser(validTargetUserId, 'group:members_updated', {
        groupId: validGroupId,
        deleted: true,
      });
      evictAllFromGroup(validGroupId);
    } else {
      evictUserFromGroup(validGroupId, validTargetUserId);
      emitToGroup(validGroupId, 'group:members_updated', { groupId: validGroupId });
      emitToUser(validTargetUserId, 'group:members_updated', { groupId: validGroupId });
    }

    return {
      groupId: validGroupId,
      deleted: txResult.deleted,
      removedUserId: validTargetUserId,
      promotedUserId: txResult.promotedUserId,
    };
  },

  /**
   * Fetch cursor-paginated chat messages (member-only).
   * Marks the group as read ONLY on initial load (when no cursor is provided).
   * @param {string} groupId
   * @param {string} userId
   * @param {{ cursor?: string, limit?: number|string }} [options]
   */
  async getMessages(groupId, userId, { cursor, limit = 50 } = {}) {
    const validGroupId = assertUuid(groupId, 'groupId');
    await this.ensureMember(validGroupId, userId);

    const hasCursor = typeof cursor === 'string' && cursor.trim().length > 0;
    const validCursor = hasCursor ? assertUuid(cursor, 'cursor') : undefined;

    const result = await groupRepository.getMessages(validGroupId, {
      cursor: validCursor,
      limit,
    });

    if (!hasCursor) {
      await groupRepository.markRead(validGroupId, userId);
    }

    return {
      messages: result.messages.map(sanitizeMessage),
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
    };
  },

  /**
   * Send a chat message (text or linked to a document in the SAME group).
   * @param {string} groupId
   * @param {string} userId
   * @param {{ content?: string, documentId?: string }} payload
   */
  async sendMessage(groupId, userId, { content = '', documentId } = {}) {
    const validGroupId = assertUuid(groupId, 'groupId');
    await this.ensureMember(validGroupId, userId);

    let type = 'text';
    let finalContent = typeof content === 'string' ? content.trim() : '';
    let validDocumentId = null;

    if (documentId) {
      validDocumentId = assertUuid(documentId, 'documentId');
      const doc = await groupRepository.findDocumentById(validDocumentId);
      if (!doc || doc.groupId !== validGroupId) {
        throw ApiError.notFound('Document not found in this group');
      }
      type = 'file';
      if (!finalContent) {
        finalContent = doc.originalName;
      }
    }

    if (!finalContent) {
      throw ApiError.badRequest('Message content is required when no document is attached');
    }

    const message = await groupRepository.createMessage({
      groupId: validGroupId,
      senderId: userId,
      type,
      content: finalContent,
      documentId: validDocumentId,
    });

    const safeMessage = sanitizeMessage(message);
    emitToGroup(validGroupId, 'group:message', safeMessage);
    return safeMessage;
  },

  /**
   * Toggle pin status on a message (group owner or message sender).
   * Verifies message belongs to the specified group.
   * @param {string} groupId
   * @param {string} userId
   * @param {string} msgId
   */
  async togglePinMessage(groupId, userId, msgId) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const validMsgId = assertUuid(msgId, 'msgId');

    const membership = await this.ensureMember(validGroupId, userId);
    const msg = await groupRepository.findMessageById(validMsgId);
    if (!msg || msg.groupId !== validGroupId) {
      throw ApiError.notFound('Message not found in this group');
    }

    if (membership.role !== 'owner' && msg.senderId !== userId) {
      throw ApiError.forbidden('Only group owners or the message author can pin this message');
    }

    const updated = await groupRepository.togglePinMessage(validMsgId, !msg.isPinned);
    const safeUpdated = sanitizeMessage(updated);
    emitToGroup(validGroupId, 'group:message_updated', safeUpdated);
    return safeUpdated;
  },

  /**
   * Delete a message (group owner or message sender).
   * Verifies message belongs to the specified group.
   * @param {string} groupId
   * @param {string} userId
   * @param {string} msgId
   */
  async deleteMessage(groupId, userId, msgId) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const validMsgId = assertUuid(msgId, 'msgId');

    const membership = await this.ensureMember(validGroupId, userId);
    const msg = await groupRepository.findMessageById(validMsgId);
    if (!msg || msg.groupId !== validGroupId) {
      throw ApiError.notFound('Message not found in this group');
    }

    if (membership.role !== 'owner' && msg.senderId !== userId) {
      throw ApiError.forbidden('Only group owners or the message author can delete this message');
    }

    await groupRepository.deleteMessage(validMsgId);
    emitToGroup(validGroupId, 'group:message_deleted', {
      groupId: validGroupId,
      messageId: validMsgId,
    });

    return { groupId: validGroupId, messageId: validMsgId };
  },

  /**
   * List all documents in a group (member-only), stripping server disk filenames.
   * @param {string} groupId
   * @param {string} userId
   */
  async getDocuments(groupId, userId) {
    const validGroupId = assertUuid(groupId, 'groupId');
    await this.ensureMember(validGroupId, userId);
    const docs = await groupRepository.getDocuments(validGroupId);
    return docs.map(sanitizeDocument);
  },

  /**
   * Persist an uploaded group document record (and optionally post a file message to chat).
   * Cleans up the disk file (and DB record if message creation fails) on any error.
   * @param {string} groupId
   * @param {string} userId
   * @param {Express.Multer.File} file
   * @param {{ postToChat?: boolean }} [options]
   */
  async uploadDocument(groupId, userId, file, { postToChat = true } = {}) {
    if (!file) {
      throw ApiError.badRequest('Vui lòng chọn tệp để tải lên');
    }

    let createdDoc = null;
    try {
      const validGroupId = assertUuid(groupId, 'groupId');
      await this.ensureMember(validGroupId, userId);

      const originalName = sanitizeOriginalFilename(file.originalname);
      createdDoc = await groupRepository.createDocument({
        groupId: validGroupId,
        uploadedById: userId,
        originalName,
        storedName: path.basename(file.filename),
        mimeType: String(file.mimetype || 'application/octet-stream').slice(0, 120),
        sizeBytes: file.size,
      });

      let safeMessage = null;
      if (postToChat) {
        const message = await groupRepository.createMessage({
          groupId: validGroupId,
          senderId: userId,
          type: 'file',
          content: originalName,
          documentId: createdDoc.id,
        });
        safeMessage = sanitizeMessage(message);
      }

      const safeDoc = sanitizeDocument(createdDoc);
      emitToGroup(validGroupId, 'group:document_added', {
        groupId: validGroupId,
        document: safeDoc,
      });
      if (safeMessage) {
        emitToGroup(validGroupId, 'group:message', safeMessage);
      }

      return { document: safeDoc, message: safeMessage };
    } catch (err) {
      if (createdDoc?.id) {
        await groupRepository.deleteDocument(createdDoc.id).catch((delErr) => {
          logger.warn('[GroupService] Failed to rollback document record:', delErr.message);
        });
      }
      await unlinkStoredFile(file.filename);
      throw err;
    }
  },

  /**
   * Resolve a group document for authenticated download (group member or system admin).
   * Prevents cross-group IDOR and path traversal.
   * @param {string} groupId
   * @param {string} docId
   * @param {{ id: string, role: string }} user
   */
  async getDocumentForDownload(groupId, docId, user) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const validDocId = assertUuid(docId, 'docId');

    if (user.role !== 'admin') {
      await this.ensureMember(validGroupId, user.id);
    } else {
      const group = await groupRepository.findByIdWithDetails(validGroupId);
      if (!group) {
        throw ApiError.notFound('Group not found');
      }
    }

    const doc = await groupRepository.findDocumentById(validDocId);
    if (!doc || doc.groupId !== validGroupId) {
      throw ApiError.notFound('Document not found in this group');
    }

    const filePath = resolveStoredDocumentPath(doc.storedName);
    if (!fs.existsSync(filePath)) {
      throw ApiError.notFound('Document file not found on server');
    }

    return {
      filePath,
      originalName: sanitizeOriginalFilename(doc.originalName),
      mimeType: doc.mimeType,
      sizeBytes: doc.sizeBytes,
    };
  },

  /**
   * Delete a group document from DB and disk (uploader, group owner, or system admin).
   * @param {string} groupId
   * @param {string} docId
   * @param {{ id: string, role: string }} user
   */
  async deleteDocument(groupId, docId, user) {
    const validGroupId = assertUuid(groupId, 'groupId');
    const validDocId = assertUuid(docId, 'docId');

    let membership = null;
    if (user.role !== 'admin') {
      membership = await this.ensureMember(validGroupId, user.id);
    } else {
      const group = await groupRepository.findByIdWithDetails(validGroupId);
      if (!group) {
        throw ApiError.notFound('Group not found');
      }
    }

    const doc = await groupRepository.findDocumentById(validDocId);
    if (!doc || doc.groupId !== validGroupId) {
      throw ApiError.notFound('Document not found in this group');
    }

    if (
      user.role !== 'admin' &&
      membership?.role !== 'owner' &&
      doc.uploadedById !== user.id
    ) {
      throw ApiError.forbidden('You do not have permission to delete this document');
    }

    await groupRepository.deleteDocument(validDocId);
    await unlinkStoredFile(doc.storedName);

    emitToGroup(validGroupId, 'group:document_deleted', {
      groupId: validGroupId,
      documentId: validDocId,
    });

    return { groupId: validGroupId, documentId: validDocId };
  },

  /**
   * List bookings linked to a group (member-only).
   * @param {string} groupId
   * @param {string} userId
   */
  async getGroupBookings(groupId, userId) {
    const validGroupId = assertUuid(groupId, 'groupId');
    await this.ensureMember(validGroupId, userId);
    return groupRepository.getGroupBookings(validGroupId);
  },

  /**
   * Notify group members and post a system chat card for booking lifecycle events.
   * Safe for callers to await or fire-and-forget; skips cleanly if group does not exist.
   *
   * Email hook contract for Task 5:
   *   `emailService.sendGroupMeetingInvitation(booking, recipientUser, group)`
   *
   * @param {string} groupId
   * @param {string} actorId
   * @param {object} booking
   * @param {'created' | 'approved' | 'cancelled'} eventType
   */
  async notifyGroupBookingEvent(groupId, actorId, booking, eventType) {
    if (!groupId || typeof groupId !== 'string' || !UUID_REGEX.test(groupId.trim())) {
      return null;
    }
    const validGroupId = groupId.trim();

    const group = await groupRepository.findByIdWithDetails(validGroupId);
    if (!group) {
      logger.warn(`[GroupService] Group ${validGroupId} not found for booking event ${eventType}`);
      return null;
    }

    const members = group.members || [];
    const effectiveActorId = actorId || booking?.userId || group.createdById;
    const actorMember = members.find((m) => m.userId === effectiveActorId);
    const actorName = actorMember?.user?.fullName || booking?.user?.fullName || 'Một thành viên';
    const recipients = members.filter((m) => m.userId !== effectiveActorId);

    const title = booking?.title || 'Cuộc họp';
    const roomName = booking?.room?.name || '';
    const timeSummary = formatBookingWindow(booking);
    const bookingId = booking?.id || null;

    if (eventType === 'created') {
      const contentParts = [`${actorName} đã đặt cuộc họp "${title}"`];
      if (roomName) contentParts.push(`tại ${roomName}`);
      const messageContent = timeSummary
        ? `${contentParts.join(' ')} · ${timeSummary}`
        : contentParts.join(' ');

      const systemMessage = await groupRepository.createMessage({
        groupId: validGroupId,
        senderId: effectiveActorId,
        type: 'system',
        content: messageContent,
        bookingId,
      });

      const safeSystemMessage = sanitizeMessage(systemMessage);
      emitToGroup(validGroupId, 'group:message', safeSystemMessage);

      const notifTitle = `Cuộc họp mới trong nhóm "${group.name}"`;
      await Promise.allSettled(
        recipients.map((recipient) =>
          notificationService
            .createNotification(
              recipient.userId,
              'group_meeting_created',
              notifTitle,
              messageContent,
              bookingId
            )
            .catch((err) => {
              logger.error(
                `[GroupService] Failed to notify member ${recipient.userId} of meeting:`,
                err.message
              );
            })
        )
      );

      if (typeof emailService.sendGroupMeetingInvitation === 'function') {
        for (const recipient of recipients) {
          Promise.resolve(
            emailService.sendGroupMeetingInvitation(booking, recipient.user, group)
          ).catch((err) => {
            logger.error(
              `[GroupService] Failed to email member ${recipient.user?.email}:`,
              err.message
            );
          });
        }
      }

      return safeSystemMessage;
    }

    if (eventType === 'approved' || eventType === 'cancelled') {
      const isApproved = eventType === 'approved';
      const notifType = isApproved ? 'booking_approved' : 'booking_cancelled';
      const notifTitle = isApproved
        ? `Cuộc họp nhóm đã được duyệt: "${title}"`
        : `Cuộc họp nhóm đã bị hủy: "${title}"`;
      const detailParts = [`Cuộc họp "${title}" của nhóm "${group.name}"`];
      if (isApproved && roomName) detailParts.push(`tại ${roomName}`);
      if (timeSummary) detailParts.push(`(${timeSummary})`);
      detailParts.push(isApproved ? 'đã được duyệt.' : 'đã bị hủy.');
      const notifMessage = detailParts.join(' ');

      // booking.service.js notifies the booking creator directly on approve/cancel.
      const statusRecipients = recipients.filter((r) => r.userId !== booking?.userId);

      await Promise.allSettled(
        statusRecipients.map((recipient) =>
          notificationService
            .createNotification(recipient.userId, notifType, notifTitle, notifMessage, bookingId)
            .catch((err) => {
              logger.error(
                `[GroupService] Failed to notify member ${recipient.userId} (${eventType}):`,
                err.message
              );
            })
        )
      );

      return null;
    }

    logger.warn(`[GroupService] Unknown booking eventType: ${eventType}`);
    return null;
  },
};

module.exports = groupService;
