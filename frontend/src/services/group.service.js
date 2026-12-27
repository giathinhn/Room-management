import api from './api';

/**
 * Extract a server error message from an Axios error, supporting the standard
 * `{ success: false, error: { code, message } }` envelope and legacy `{ message }`.
 * @param {unknown} err
 * @param {string} fallback
 * @returns {string}
 */
export function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.response?.data?.message || fallback;
}

/**
 * Group API service — wraps all /api/groups endpoints for Meeting Groups.
 */
const groupService = {
  /**
   * List all groups the authenticated user belongs to.
   */
  async getGroups() {
    const { data } = await api.get('/groups');
    return data;
  },

  /**
   * Create a new meeting group.
   * @param {{ name: string, description?: string | null, memberIds?: string[] }} payload
   */
  async createGroup({ name, description, memberIds }) {
    const body = { name };
    if (description !== undefined) body.description = description;
    if (memberIds !== undefined) body.memberIds = memberIds;

    const { data } = await api.post('/groups', body);
    return data;
  },

  /**
   * Get full group details including members, pinned messages, and online user IDs.
   * @param {string} groupId
   */
  async getGroup(groupId) {
    const { data } = await api.get(`/groups/${groupId}`);
    return data;
  },

  /**
   * Update group name and/or description (group owner only).
   * @param {string} groupId
   * @param {{ name?: string, description?: string | null }} payload
   */
  async updateGroup(groupId, { name, description }) {
    const body = {};
    if (name !== undefined) body.name = name;
    if (description !== undefined) body.description = description;

    const { data } = await api.patch(`/groups/${groupId}`, body);
    return data;
  },

  /**
   * Delete a group (group owner or system admin).
   * @param {string} groupId
   */
  async deleteGroup(groupId) {
    const { data } = await api.delete(`/groups/${groupId}`);
    return data;
  },

  /**
   * Search active users by name or email, optionally excluding current group members.
   * @param {string} [q]
   * @param {string} [excludeGroupId]
   */
  async searchUsers(q = '', excludeGroupId) {
    const searchParams = new URLSearchParams();
    if (q !== undefined && q !== null && String(q).trim() !== '') {
      searchParams.append('q', String(q).trim());
    }
    if (excludeGroupId) {
      searchParams.append('excludeGroupId', excludeGroupId);
    }

    const query = searchParams.toString();
    const { data } = await api.get(`/groups/users/search${query ? `?${query}` : ''}`);
    return data;
  },

  /**
   * Add members to a group (group owner only).
   * @param {string} groupId
   * @param {string[]} userIds
   */
  async addMembers(groupId, userIds) {
    const { data } = await api.post(`/groups/${groupId}/members`, { userIds });
    return data;
  },

  /**
   * Update a member's role in a group ('owner' | 'member').
   * @param {string} groupId
   * @param {string} userId
   * @param {'owner' | 'member'} role
   */
  async updateMemberRole(groupId, userId, role) {
    const { data } = await api.patch(`/groups/${groupId}/members/${userId}`, { role });
    return data;
  },

  /**
   * Remove a member from a group or leave the group.
   * @param {string} groupId
   * @param {string} userId
   */
  async removeMember(groupId, userId) {
    const { data } = await api.delete(`/groups/${groupId}/members/${userId}`);
    return data;
  },

  /**
   * Fetch cursor-paginated messages for a group.
   * @param {string} groupId
   * @param {{ cursor?: string, limit?: number }} [options]
   */
  async getMessages(groupId, { cursor, limit } = {}) {
    const searchParams = new URLSearchParams();
    if (cursor) searchParams.append('cursor', cursor);
    if (limit !== undefined && limit !== null) searchParams.append('limit', String(limit));

    const query = searchParams.toString();
    const { data } = await api.get(`/groups/${groupId}/messages${query ? `?${query}` : ''}`);
    return data;
  },

  /**
   * Send a chat message (text and/or attached group document).
   * @param {string} groupId
   * @param {{ content?: string, documentId?: string }} payload
   */
  async sendMessage(groupId, { content, documentId }) {
    const body = {};
    if (content !== undefined) body.content = content;
    if (documentId) body.documentId = documentId;

    const { data } = await api.post(`/groups/${groupId}/messages`, body);
    return data;
  },

  /**
   * Toggle pinned status on a message (group owner only).
   * @param {string} groupId
   * @param {string} msgId
   */
  async togglePinMessage(groupId, msgId) {
    const { data } = await api.patch(`/groups/${groupId}/messages/${msgId}/pin`);
    return data;
  },

  /**
   * Delete a message (sender, group owner, or system admin).
   * @param {string} groupId
   * @param {string} msgId
   */
  async deleteMessage(groupId, msgId) {
    const { data } = await api.delete(`/groups/${groupId}/messages/${msgId}`);
    return data;
  },

  /**
   * List all documents uploaded to a group.
   * @param {string} groupId
   */
  async getDocuments(groupId) {
    const { data } = await api.get(`/groups/${groupId}/documents`);
    return data;
  },

  /**
   * Upload a document to a group repository (and optionally post to chat).
   * @param {string} groupId
   * @param {File} file
   * @param {boolean} [postToChat=true]
   */
  async uploadDocument(groupId, file, postToChat = true) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('postToChat', String(Boolean(postToChat)));

    const { data } = await api.post(`/groups/${groupId}/documents`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
      timeout: 60000,
    });
    return data;
  },

  /**
   * Download a group document as an authenticated Blob and trigger browser save.
   * @param {string} groupId
   * @param {string} docId
   * @param {string} filename
   */
  async downloadDocument(groupId, docId, filename) {
    const response = await api.get(`/groups/${groupId}/documents/${docId}/download`, {
      responseType: 'blob',
    });

    const blob = response.data instanceof Blob ? response.data : new Blob([response.data]);
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    try {
      anchor.href = url;
      anchor.download = filename || 'document';
      document.body.appendChild(anchor);
      anchor.click();
    } finally {
      if (anchor.parentNode) {
        anchor.parentNode.removeChild(anchor);
      }
      setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    }
  },

  /**
   * Delete a group document (uploader, group owner, or system admin).
   * @param {string} groupId
   * @param {string} docId
   */
  async deleteDocument(groupId, docId) {
    const { data } = await api.delete(`/groups/${groupId}/documents/${docId}`);
    return data;
  },

  /**
   * List bookings linked to a group.
   * @param {string} groupId
   */
  async getGroupBookings(groupId) {
    const { data } = await api.get(`/groups/${groupId}/bookings`);
    return data;
  },
};

export default groupService;
