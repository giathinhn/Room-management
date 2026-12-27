const { z } = require('zod');

const GROUP_ROLES = ['owner', 'member'];

/**
 * Schema for creating a new meeting group.
 * - name: 2–100 characters
 * - description: optional, max 500 characters
 * - memberIds: optional array of UUIDs, max 50
 */
const createGroupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { message: 'Group name must be at least 2 characters' })
    .max(100, { message: 'Group name must not exceed 100 characters' }),
  description: z
    .string()
    .trim()
    .max(500, { message: 'Description must not exceed 500 characters' })
    .optional()
    .nullable(),
  memberIds: z
    .array(z.string().uuid({ message: 'Each memberId must be a valid UUID' }))
    .max(50, { message: 'Cannot add more than 50 initial members' })
    .optional(),
});

/**
 * Schema for updating group metadata.
 */
const updateGroupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { message: 'Group name must be at least 2 characters' })
    .max(100, { message: 'Group name must not exceed 100 characters' })
    .optional(),
  description: z
    .string()
    .trim()
    .max(500, { message: 'Description must not exceed 500 characters' })
    .optional()
    .nullable(),
});

/**
 * Schema for adding member(s) to a group.
 */
const addMembersSchema = z.object({
  userIds: z
    .array(z.string().uuid({ message: 'Each userId must be a valid UUID' }))
    .min(1, { message: 'At least one userId is required' })
    .max(50, { message: 'Cannot add more than 50 members at once' }),
});

/**
 * Schema for updating a group member's role.
 */
const updateMemberRoleSchema = z.object({
  role: z.enum(GROUP_ROLES, {
    error: `Role must be one of: ${GROUP_ROLES.join(', ')}`,
  }),
});

/**
 * Schema for sending a message to a group.
 * - content: up to 2000 characters; required unless documentId is attached
 * - documentId: optional UUID referencing an uploaded group document
 */
const sendMessageSchema = z
  .object({
    content: z
      .string()
      .trim()
      .max(2000, { message: 'Message must not exceed 2000 characters' })
      .optional()
      .default(''),
    documentId: z
      .string()
      .uuid({ message: 'documentId must be a valid UUID' })
      .optional(),
  })
  .refine((data) => data.content.length > 0 || Boolean(data.documentId), {
    message: 'Message content is required when no document is attached',
    path: ['content'],
  });

module.exports = {
  createGroupSchema,
  updateGroupSchema,
  addMembersSchema,
  updateMemberRoleSchema,
  sendMessageSchema,
  GROUP_ROLES,
};
