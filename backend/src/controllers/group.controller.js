const groupService = require('../services/group.service');
const { uploadGroupDocument } = require('../middlewares/upload.middleware');
const ApiError = require('../utils/ApiError');

/**
 * Group controller — thin HTTP layer delegating to groupService.
 */
const groupController = {
  /**
   * Middleware: validate group ID & membership BEFORE Multer writes any file to disk.
   */
  async ensureMemberForUpload(req, _res, next) {
    try {
      await groupService.ensureMember(req.params.id, req.user.id);
      return next();
    } catch (err) {
      return next(err);
    }
  },

  /**
   * Middleware: invoke Multer single-file upload and map Multer errors to 400 ApiError.
   */
  handleDocumentUpload(req, res, next) {
    uploadGroupDocument.single('file')(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(ApiError.badRequest('Tệp vượt quá dung lượng tối đa 10MB.'));
      }
      if (err.name === 'MulterError') {
        return next(ApiError.badRequest(err.message));
      }
      return next(err);
    });
  },

  /**
   * GET /api/groups
   */
  async listGroups(req, res, next) {
    try {
      const groups = await groupService.listUserGroups(req.user.id);
      return res.status(200).json({ success: true, data: groups });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * POST /api/groups
   */
  async createGroup(req, res, next) {
    try {
      const group = await groupService.createGroup(req.user.id, req.body);
      return res.status(201).json({ success: true, data: group });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * GET /api/groups/users/search?q=&excludeGroupId=
   */
  async searchUsers(req, res, next) {
    try {
      const { q, excludeGroupId } = req.query;
      const users = await groupService.searchUsers(q, excludeGroupId);
      return res.status(200).json({ success: true, data: users });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * GET /api/groups/:id
   */
  async getGroupById(req, res, next) {
    try {
      const group = await groupService.getGroupById(req.params.id, req.user.id);
      return res.status(200).json({ success: true, data: group });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * PATCH /api/groups/:id
   */
  async updateGroup(req, res, next) {
    try {
      const group = await groupService.updateGroup(req.params.id, req.user.id, req.body);
      return res.status(200).json({ success: true, data: group });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * DELETE /api/groups/:id
   */
  async deleteGroup(req, res, next) {
    try {
      const result = await groupService.deleteGroup(req.params.id, req.user);
      return res.status(200).json({ success: true, data: result });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * POST /api/groups/:id/members
   */
  async addMembers(req, res, next) {
    try {
      const result = await groupService.addMembers(req.params.id, req.user.id, req.body.userIds);
      return res.status(200).json({ success: true, data: result });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * PATCH /api/groups/:id/members/:userId
   */
  async updateMemberRole(req, res, next) {
    try {
      const member = await groupService.updateMemberRole(
        req.params.id,
        req.user.id,
        req.params.userId,
        req.body.role
      );
      return res.status(200).json({ success: true, data: member });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * DELETE /api/groups/:id/members/:userId
   */
  async removeMember(req, res, next) {
    try {
      const result = await groupService.removeMember(
        req.params.id,
        req.user.id,
        req.params.userId
      );
      return res.status(200).json({ success: true, data: result });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * GET /api/groups/:id/messages?cursor=&limit=50
   */
  async getMessages(req, res, next) {
    try {
      const { cursor, limit } = req.query;
      const result = await groupService.getMessages(req.params.id, req.user.id, { cursor, limit });
      return res.status(200).json({
        success: true,
        data: result.messages,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
      });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * POST /api/groups/:id/messages
   */
  async sendMessage(req, res, next) {
    try {
      const message = await groupService.sendMessage(req.params.id, req.user.id, req.body);
      return res.status(201).json({ success: true, data: message });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * PATCH /api/groups/:id/messages/:msgId/pin
   */
  async togglePinMessage(req, res, next) {
    try {
      const message = await groupService.togglePinMessage(
        req.params.id,
        req.user.id,
        req.params.msgId
      );
      return res.status(200).json({ success: true, data: message });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * DELETE /api/groups/:id/messages/:msgId
   */
  async deleteMessage(req, res, next) {
    try {
      const result = await groupService.deleteMessage(
        req.params.id,
        req.user.id,
        req.params.msgId
      );
      return res.status(200).json({ success: true, data: result });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * GET /api/groups/:id/documents
   */
  async getDocuments(req, res, next) {
    try {
      const docs = await groupService.getDocuments(req.params.id, req.user.id);
      return res.status(200).json({ success: true, data: docs });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * POST /api/groups/:id/documents
   */
  async uploadDocument(req, res, next) {
    try {
      const postToChat = req.body?.postToChat !== 'false' && req.body?.postToChat !== false;
      const result = await groupService.uploadDocument(req.params.id, req.user.id, req.file, {
        postToChat,
      });
      return res.status(201).json({ success: true, data: result });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * GET /api/groups/:id/documents/:docId/download
   */
  async downloadDocument(req, res, next) {
    try {
      const doc = await groupService.getDocumentForDownload(
        req.params.id,
        req.params.docId,
        req.user
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.download(doc.filePath, doc.originalName, (err) => {
        if (err && !res.headersSent) {
          return next(err);
        }
        return undefined;
      });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * DELETE /api/groups/:id/documents/:docId
   */
  async deleteDocument(req, res, next) {
    try {
      const result = await groupService.deleteDocument(
        req.params.id,
        req.params.docId,
        req.user
      );
      return res.status(200).json({ success: true, data: result });
    } catch (err) {
      return next(err);
    }
  },

  /**
   * GET /api/groups/:id/bookings
   */
  async getGroupBookings(req, res, next) {
    try {
      const bookings = await groupService.getGroupBookings(req.params.id, req.user.id);
      return res.status(200).json({ success: true, data: bookings });
    } catch (err) {
      return next(err);
    }
  },
};

module.exports = groupController;
