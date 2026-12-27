const prisma = require('../config/database');

const USER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  avatar: true,
  department: true,
  role: true,
};

const USER_BASIC_SELECT = {
  id: true,
  fullName: true,
  email: true,
  avatar: true,
};

const MESSAGE_INCLUDE = {
  sender: { select: USER_SELECT },
  document: true,
  booking: {
    select: {
      id: true,
      title: true,
      startTime: true,
      endTime: true,
      status: true,
      room: {
        select: {
          id: true,
          name: true,
          location: true,
        },
      },
    },
  },
};

/**
 * Group repository — handles all Prisma calls related to meeting groups,
 * members, messages, documents, group-linked bookings, and user search.
 */
const groupRepository = {
  /**
   * List groups the given user belongs to with member count, last message,
   * unread count (messages created after lastReadAt sent by others), and role.
   * @param {string} userId
   */
  async findUserGroups(userId) {
    const memberships = await prisma.groupMember.findMany({
      where: { userId },
      include: {
        group: {
          include: {
            _count: {
              select: {
                members: true,
                documents: true,
                bookings: true,
              },
            },
            messages: {
              take: 1,
              orderBy: { createdAt: 'desc' },
              include: {
                sender: { select: USER_BASIC_SELECT },
                document: {
                  select: {
                    id: true,
                    originalName: true,
                    mimeType: true,
                    sizeBytes: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    const groups = await Promise.all(
      memberships.map(async (membership) => {
        const unreadCount = await prisma.groupMessage.count({
          where: {
            groupId: membership.groupId,
            createdAt: { gt: membership.lastReadAt },
            senderId: { not: userId },
          },
        });

        const { messages, ...groupData } = membership.group;
        return {
          ...groupData,
          memberCount: groupData._count.members,
          documentCount: groupData._count.documents,
          bookingCount: groupData._count.bookings,
          lastMessage: messages[0] || null,
          unreadCount,
          role: membership.role,
          joinedAt: membership.joinedAt,
          lastReadAt: membership.lastReadAt,
        };
      })
    );

    groups.sort((a, b) => {
      const aTime = new Date(a.lastMessage?.createdAt || a.updatedAt).getTime();
      const bTime = new Date(b.lastMessage?.createdAt || b.updatedAt).getTime();
      return bTime - aTime;
    });

    return groups;
  },

  /**
   * Find a group by ID with creator, ordered members, pinned messages, and counts.
   * @param {string} groupId
   */
  async findByIdWithDetails(groupId) {
    const [group, upcomingBookingsCount] = await Promise.all([
      prisma.group.findUnique({
        where: { id: groupId },
        include: {
          creator: { select: USER_SELECT },
          members: {
            orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
            include: {
              user: { select: USER_SELECT },
            },
          },
          messages: {
            where: { isPinned: true },
            orderBy: { createdAt: 'desc' },
            include: MESSAGE_INCLUDE,
          },
          _count: {
            select: {
              members: true,
              documents: true,
              bookings: true,
            },
          },
        },
      }),
      prisma.booking.count({
        where: {
          groupId,
          status: { in: ['pending', 'approved'] },
          endTime: { gt: new Date() },
        },
      }),
    ]);

    if (!group) return null;

    const { messages, ...rest } = group;
    return {
      ...rest,
      pinnedMessages: messages,
      upcomingBookingsCount,
    };
  },

  /**
   * Find a user's membership record in a group.
   * @param {string} groupId
   * @param {string} userId
   */
  async findMembership(groupId, userId) {
    return prisma.groupMember.findUnique({
      where: {
        groupId_userId: { groupId, userId },
      },
      include: {
        user: { select: USER_SELECT },
      },
    });
  },

  /**
   * Transactionally create a group, add creator as owner, and add valid unique memberIds as members.
   * @param {{ name: string, description?: string | null, createdById: string, memberIds?: string[] }} params
   */
  async createGroup({ name, description = null, createdById, memberIds = [] }) {
    return prisma.$transaction(async (tx) => {
      const candidateIds = Array.from(
        new Set((memberIds || []).filter((id) => id && id !== createdById))
      );

      let validMemberIds = [];
      if (candidateIds.length > 0) {
        const activeUsers = await tx.user.findMany({
          where: {
            id: { in: candidateIds },
            isActive: true,
          },
          select: { id: true },
        });
        validMemberIds = activeUsers.map((u) => u.id);
      }

      const group = await tx.group.create({
        data: {
          name,
          description,
          createdById,
        },
      });

      const memberRows = [
        { groupId: group.id, userId: createdById, role: 'owner' },
        ...validMemberIds.map((userId) => ({
          groupId: group.id,
          userId,
          role: 'member',
        })),
      ];

      await tx.groupMember.createMany({
        data: memberRows,
        skipDuplicates: true,
      });

      return tx.group.findUnique({
        where: { id: group.id },
        include: {
          creator: { select: USER_SELECT },
          members: {
            orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
            include: {
              user: { select: USER_SELECT },
            },
          },
          _count: {
            select: {
              members: true,
              documents: true,
              bookings: true,
            },
          },
        },
      });
    });
  },

  /**
   * Update group name/description.
   * @param {string} groupId
   * @param {{ name?: string, description?: string | null }} data
   */
  async updateGroup(groupId, data) {
    const updateData = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.description !== undefined) updateData.description = data.description;

    return prisma.group.update({
      where: { id: groupId },
      data: updateData,
      include: {
        creator: { select: USER_SELECT },
        _count: {
          select: {
            members: true,
            documents: true,
            bookings: true,
          },
        },
      },
    });
  },

  /**
   * Delete a group by ID.
   * @param {string} groupId
   */
  async deleteGroup(groupId) {
    return prisma.group.delete({
      where: { id: groupId },
    });
  },

  /**
   * Add active existing users to a group as members (deduplicating and skipping existing members).
   * Returns newly added user IDs alongside the inserted count.
   * @param {string} groupId
   * @param {string[]} userIds
   * @returns {Promise<{ addedUserIds: string[], count: number }>}
   */
  async addMembers(groupId, userIds) {
    const uniqueIds = Array.from(new Set((userIds || []).filter(Boolean)));
    if (uniqueIds.length === 0) {
      return { addedUserIds: [], count: 0 };
    }

    return prisma.$transaction(async (tx) => {
      const activeUsers = await tx.user.findMany({
        where: {
          id: { in: uniqueIds },
          isActive: true,
        },
        select: { id: true },
      });
      const activeIds = activeUsers.map((u) => u.id);
      if (activeIds.length === 0) {
        return { addedUserIds: [], count: 0 };
      }

      const existingMembers = await tx.groupMember.findMany({
        where: {
          groupId,
          userId: { in: activeIds },
        },
        select: { userId: true },
      });
      const existingIdSet = new Set(existingMembers.map((m) => m.userId));
      const addedUserIds = activeIds.filter((id) => !existingIdSet.has(id));
      if (addedUserIds.length === 0) {
        return { addedUserIds: [], count: 0 };
      }

      const result = await tx.groupMember.createMany({
        data: addedUserIds.map((userId) => ({
          groupId,
          userId,
          role: 'member',
        })),
        skipDuplicates: true,
      });

      return { addedUserIds, count: result.count };
    });
  },

  /**
   * Update a member's role in a group.
   * @param {string} groupId
   * @param {string} userId
   * @param {'owner' | 'member'} role
   */
  async updateMemberRole(groupId, userId, role) {
    return prisma.groupMember.update({
      where: {
        groupId_userId: { groupId, userId },
      },
      data: { role },
      include: {
        user: { select: USER_SELECT },
      },
    });
  },

  /**
   * Remove a member from a group.
   * @param {string} groupId
   * @param {string} userId
   */
  async removeMember(groupId, userId) {
    return prisma.groupMember.delete({
      where: {
        groupId_userId: { groupId, userId },
      },
    });
  },

  /**
   * List all members of a group ordered by join date ascending.
   * @param {string} groupId
   */
  async getMembers(groupId) {
    return prisma.groupMember.findMany({
      where: { groupId },
      orderBy: { joinedAt: 'asc' },
      include: {
        user: { select: USER_SELECT },
      },
    });
  },

  /**
   * Cursor-paginated messages for a group, returned in chronological order (oldest first).
   * @param {string} groupId
   * @param {{ cursor?: string, limit?: number }} [options]
   */
  async getMessages(groupId, { cursor, limit = 50 } = {}) {
    const take = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    const hasCursor = typeof cursor === 'string' && cursor.trim().length > 0;

    const rows = await prisma.groupMessage.findMany({
      where: { groupId },
      take: take + 1,
      ...(hasCursor ? { cursor: { id: cursor.trim() }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: MESSAGE_INCLUDE,
    });

    const hasMore = rows.length > take;
    const pageRows = hasMore ? rows.slice(0, take) : rows;
    const nextCursor = hasMore ? pageRows[pageRows.length - 1].id : null;

    return {
      messages: pageRows.reverse(),
      nextCursor,
      hasMore,
    };
  },

  /**
   * Mark all current messages in a group as read for a user.
   * @param {string} groupId
   * @param {string} userId
   */
  async markRead(groupId, userId) {
    return prisma.groupMember.update({
      where: {
        groupId_userId: { groupId, userId },
      },
      data: { lastReadAt: new Date() },
    });
  },

  /**
   * Create a message in a group.
   * @param {{ groupId: string, senderId: string, type?: 'text' | 'file' | 'system', content: string, documentId?: string | null, bookingId?: string | null }} params
   */
  async createMessage({
    groupId,
    senderId,
    type = 'text',
    content,
    documentId = null,
    bookingId = null,
  }) {
    return prisma.groupMessage.create({
      data: {
        groupId,
        senderId,
        type,
        content,
        documentId,
        bookingId,
      },
      include: MESSAGE_INCLUDE,
    });
  },

  /**
   * Find a single message by ID with relations.
   * @param {string} messageId
   */
  async findMessageById(messageId) {
    return prisma.groupMessage.findUnique({
      where: { id: messageId },
      include: MESSAGE_INCLUDE,
    });
  },

  /**
   * Toggle pin status on a group message.
   * @param {string} messageId
   * @param {boolean} isPinned
   */
  async togglePinMessage(messageId, isPinned) {
    return prisma.groupMessage.update({
      where: { id: messageId },
      data: { isPinned: Boolean(isPinned) },
      include: MESSAGE_INCLUDE,
    });
  },

  /**
   * Delete a group message by ID.
   * @param {string} messageId
   */
  async deleteMessage(messageId) {
    return prisma.groupMessage.delete({
      where: { id: messageId },
    });
  },

  /**
   * List documents in a group, newest first.
   * @param {string} groupId
   */
  async getDocuments(groupId) {
    return prisma.groupDocument.findMany({
      where: { groupId },
      orderBy: { createdAt: 'desc' },
      include: {
        uploadedBy: { select: USER_BASIC_SELECT },
      },
    });
  },

  /**
   * Create a document record in a group.
   * @param {{ groupId: string, uploadedById: string, originalName: string, storedName: string, mimeType: string, sizeBytes: number }} params
   */
  async createDocument({
    groupId,
    uploadedById,
    originalName,
    storedName,
    mimeType,
    sizeBytes,
  }) {
    return prisma.groupDocument.create({
      data: {
        groupId,
        uploadedById,
        originalName,
        storedName,
        mimeType,
        sizeBytes,
      },
      include: {
        uploadedBy: { select: USER_BASIC_SELECT },
      },
    });
  },

  /**
   * Find a document record by ID.
   * @param {string} docId
   */
  async findDocumentById(docId) {
    return prisma.groupDocument.findUnique({
      where: { id: docId },
      include: {
        uploadedBy: { select: USER_BASIC_SELECT },
      },
    });
  },

  /**
   * Delete a document record by ID.
   * @param {string} docId
   */
  async deleteDocument(docId) {
    return prisma.groupDocument.delete({
      where: { id: docId },
    });
  },

  /**
   * List bookings linked to a group, ordered by startTime descending.
   * @param {string} groupId
   */
  async getGroupBookings(groupId) {
    return prisma.booking.findMany({
      where: { groupId },
      orderBy: { startTime: 'desc' },
      include: {
        room: {
          select: {
            id: true,
            name: true,
            location: true,
            capacity: true,
          },
        },
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
      },
    });
  },

  /**
   * Search active users by fullName or email (case-insensitive),
   * optionally excluding users who are already members of excludeGroupId.
   * @param {string} [q]
   * @param {string} [excludeGroupId]
   */
  async searchActiveUsers(q, excludeGroupId) {
    const where = {
      isActive: true,
    };

    const trimmed = typeof q === 'string' ? q.trim() : '';
    if (trimmed) {
      where.OR = [
        { fullName: { contains: trimmed, mode: 'insensitive' } },
        { email: { contains: trimmed, mode: 'insensitive' } },
      ];
    }

    if (excludeGroupId) {
      where.groupMemberships = {
        none: { groupId: excludeGroupId },
      };
    }

    return prisma.user.findMany({
      where,
      take: 20,
      orderBy: { fullName: 'asc' },
      select: USER_SELECT,
    });
  },
};

module.exports = groupRepository;
