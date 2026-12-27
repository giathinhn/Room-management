const express = require('express');
const groupController = require('../controllers/group.controller');
const authenticate = require('../middlewares/auth.middleware');
const validate = require('../middlewares/validate.middleware');
const {
  createGroupSchema,
  updateGroupSchema,
  addMembersSchema,
  updateMemberRoleSchema,
  sendMessageSchema,
} = require('../validators/group.validator');

const router = express.Router();

// All group endpoints require authentication
router.use(authenticate);

// ── Collection routes ────────────────────────────────────────────────────────
router.get('/', groupController.listGroups);
router.post('/', validate(createGroupSchema), groupController.createGroup);

// ⚠️ /users/search MUST be registered before /:id so Express doesn't capture "users" as :id
router.get('/users/search', groupController.searchUsers);

// ── Single group routes ──────────────────────────────────────────────────────
router.get('/:id', groupController.getGroupById);
router.patch('/:id', validate(updateGroupSchema), groupController.updateGroup);
router.delete('/:id', groupController.deleteGroup);

// ── Membership routes ────────────────────────────────────────────────────────
router.post('/:id/members', validate(addMembersSchema), groupController.addMembers);
router.patch(
  '/:id/members/:userId',
  validate(updateMemberRoleSchema),
  groupController.updateMemberRole
);
router.delete('/:id/members/:userId', groupController.removeMember);

// ── Chat message routes ──────────────────────────────────────────────────────
router.get('/:id/messages', groupController.getMessages);
router.post('/:id/messages', validate(sendMessageSchema), groupController.sendMessage);
router.patch('/:id/messages/:msgId/pin', groupController.togglePinMessage);
router.delete('/:id/messages/:msgId', groupController.deleteMessage);

// ── Document repository routes ───────────────────────────────────────────────
router.get('/:id/documents', groupController.getDocuments);
router.post(
  '/:id/documents',
  groupController.ensureMemberForUpload,
  groupController.handleDocumentUpload,
  groupController.uploadDocument
);
router.get('/:id/documents/:docId/download', groupController.downloadDocument);
router.delete('/:id/documents/:docId', groupController.deleteDocument);

// ── Group bookings route ─────────────────────────────────────────────────────
router.get('/:id/bookings', groupController.getGroupBookings);

module.exports = router;
