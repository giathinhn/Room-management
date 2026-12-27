import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  FiPlus,
  FiSearch,
  FiUsers,
  FiMessageSquare,
  FiFileText,
  FiCalendar,
  FiEdit2,
  FiTrash2,
  FiLogOut,
  FiArrowLeft,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import groupService from '../services/group.service';
import { connectSocket, getSocket } from '../services/socket.service';
import Modal from '../components/common/Modal';
import CreateGroupModal from '../components/groups/CreateGroupModal';
import GroupChatTab from '../components/groups/GroupChatTab';
import GroupDocumentsTab from '../components/groups/GroupDocumentsTab';
import GroupMeetingsTab from '../components/groups/GroupMeetingsTab';
import GroupMembersTab from '../components/groups/GroupMembersTab';
import './GroupsPage.css';

const getInitials = (name) => {
  if (!name) return 'G';
  return name
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
};

const formatListTimestamp = (dateValue, locale, t) => {
  if (!dateValue) return '';
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) return t('groups.yesterday');

  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' }).format(date);
};

const formatLastMessagePreview = (lastMessage, t) => {
  if (!lastMessage) return t('groups.lastMessageEmpty');
  if (lastMessage.type === 'system') return lastMessage.content;
  if (lastMessage.type === 'file') {
    const fileName = lastMessage.document?.originalName || lastMessage.content;
    return `${t('groups.chat.fileAttachedLabel')}: ${fileName}`;
  }
  const senderPrefix = lastMessage.sender?.fullName
    ? `${lastMessage.sender.fullName.split(' ').slice(-1)[0]}: `
    : '';
  return `${senderPrefix}${lastMessage.content || ''}`;
};

const sortGroupsByActivity = (list) => {
  return [...list].sort((a, b) => {
    const aTime = new Date(a.lastMessage?.createdAt || a.updatedAt || 0).getTime();
    const bTime = new Date(b.lastMessage?.createdAt || b.updatedAt || 0).getTime();
    return bTime - aTime;
  });
};

const upsertSortedMessage = (prev, incoming) => {
  if (!incoming?.id) return prev;
  const idx = prev.findIndex((m) => m.id === incoming.id);
  if (idx !== -1) {
    const next = [...prev];
    next[idx] = { ...next[idx], ...incoming };
    return next;
  }
  const next = [...prev, incoming];
  next.sort((a, b) => {
    const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
  return next;
};

const upsertPinnedMessage = (prev, msg) => {
  const list = Array.isArray(prev) ? prev : [];
  if (!msg?.id) return list;
  const filtered = list.filter((item) => item.id !== msg.id);
  if (!msg.isPinned) return filtered;
  return [msg, ...filtered].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
};

const upsertDocument = (prev, incoming) => {
  if (!incoming?.id) return prev;
  const idx = prev.findIndex((d) => d.id === incoming.id);
  if (idx !== -1) {
    const next = [...prev];
    next[idx] = { ...next[idx], ...incoming };
    return next;
  }
  return [incoming, ...prev];
};

const syncMessagesOnReconnect = (prev, freshMessages, freshHasMore) => {
  if (!Array.isArray(freshMessages) || freshMessages.length === 0) {
    return { messages: [], keptOlder: false };
  }
  if (!freshHasMore) {
    return { messages: freshMessages, keptOlder: false };
  }
  const oldestFreshTime = new Date(freshMessages[0].createdAt).getTime();
  const freshIds = new Set(freshMessages.map((m) => m.id));
  const olderLoaded = prev.filter((m) => {
    const tMs = new Date(m.createdAt).getTime();
    return tMs < oldestFreshTime && !freshIds.has(m.id);
  });
  return { messages: [...olderLoaded, ...freshMessages], keptOlder: olderLoaded.length > 0 };
};

function GroupsPage() {
  const { groupId: routeGroupId } = useParams();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const locale = i18n.language?.startsWith('en') ? 'en-US' : 'vi-VN';

  // Left pane: groups list
  const [groups, setGroups] = useState([]);
  const [isLoadingGroups, setIsLoadingGroups] = useState(true);
  const [groupSearch, setGroupSearch] = useState('');

  // Right pane: active group workspace
  const [activeGroup, setActiveGroup] = useState(null);
  const [isLoadingGroup, setIsLoadingGroup] = useState(false);
  const [activeTab, setActiveTab] = useState('chat');

  // Messages
  const [messages, setMessages] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);

  // Documents & Meetings
  const [documents, setDocuments] = useState([]);
  const [isLoadingDocs, setIsLoadingDocs] = useState(false);
  const [bookings, setBookings] = useState([]);
  const [isLoadingBookings, setIsLoadingBookings] = useState(false);

  // Realtime presence & typing
  const [onlineUserIds, setOnlineUserIds] = useState([]);
  const [typingMap, setTypingMap] = useState({});

  // Modals
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isDeletingGroup, setIsDeletingGroup] = useState(false);
  const [isLeaveOpen, setIsLeaveOpen] = useState(false);
  const [isLeavingGroup, setIsLeavingGroup] = useState(false);

  // Refs for socket handlers & async race prevention
  const activeGroupIdRef = useRef(routeGroupId || null);
  const loadSeqRef = useRef(0);
  const typingTimersRef = useRef(new Map());
  const socketErrorShownRef = useRef(false);
  const currentUserIdRef = useRef(user?.id || null);
  const messagesRef = useRef([]);
  const pendingSelfRemovalGroupIdRef = useRef(null);
  const hasConnectedOnceRef = useRef(false);
  const wasDisconnectedRef = useRef(false);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    activeGroupIdRef.current = routeGroupId || null;
  }, [routeGroupId]);

  useEffect(() => {
    currentUserIdRef.current = user?.id || null;
  }, [user?.id]);

  const clearTypingTimers = useCallback(() => {
    for (const timer of typingTimersRef.current.values()) {
      clearTimeout(timer);
    }
    typingTimersRef.current.clear();
    setTypingMap({});
  }, []);

  const fetchGroups = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setIsLoadingGroups(true);
      try {
        const res = await groupService.getGroups();
        const data = Array.isArray(res?.data) ? res.data : [];
        const currentId = activeGroupIdRef.current;
        setGroups(
          sortGroupsByActivity(
            data.map((g) => (g.id === currentId ? { ...g, unreadCount: 0 } : g))
          )
        );
      } catch (err) {
        if (!silent) {
          toast.error(err?.response?.data?.message || t('groups.toasts.loadGroupsError'));
        }
      } finally {
        if (!silent) setIsLoadingGroups(false);
      }
    },
    [t]
  );

  const refreshActiveGroupDetails = useCallback(
    async (targetGroupId, { handleRemoval = true } = {}) => {
      if (!targetGroupId || pendingSelfRemovalGroupIdRef.current === targetGroupId) return;
      try {
        const res = await groupService.getGroup(targetGroupId);
        if (
          activeGroupIdRef.current !== targetGroupId ||
          pendingSelfRemovalGroupIdRef.current === targetGroupId
        ) {
          return;
        }
        const details = res?.data;
        if (details) {
          setActiveGroup(details);
          if (Array.isArray(details.onlineUserIds)) {
            setOnlineUserIds(details.onlineUserIds);
          }
        }
      } catch (err) {
        if (
          activeGroupIdRef.current !== targetGroupId ||
          pendingSelfRemovalGroupIdRef.current === targetGroupId
        ) {
          return;
        }
        const status = err?.response?.status;
        if (handleRemoval && (status === 403 || status === 404)) {
          toast.error(
            status === 404
              ? t('groups.toasts.groupDeletedNotice')
              : t('groups.toasts.removedFromGroupNotice')
          );
          setActiveGroup(null);
          fetchGroups({ silent: true });
          navigate('/groups', { replace: true });
        }
      }
    },
    [t, fetchGroups, navigate]
  );

  const resyncActiveGroup = useCallback(
    async (targetGroupId) => {
      if (!targetGroupId || pendingSelfRemovalGroupIdRef.current === targetGroupId) return;
      const seq = loadSeqRef.current;
      const [groupRes, msgRes, docRes, bookingRes] = await Promise.allSettled([
        groupService.getGroup(targetGroupId),
        groupService.getMessages(targetGroupId, { limit: 50 }),
        groupService.getDocuments(targetGroupId),
        groupService.getGroupBookings(targetGroupId),
      ]);

      if (
        loadSeqRef.current !== seq ||
        activeGroupIdRef.current !== targetGroupId ||
        pendingSelfRemovalGroupIdRef.current === targetGroupId
      ) {
        return;
      }

      if (groupRes.status === 'fulfilled') {
        const details = groupRes.value?.data;
        if (details) {
          setActiveGroup(details);
          if (Array.isArray(details.onlineUserIds)) {
            setOnlineUserIds((prev) => (prev.length > 0 ? prev : details.onlineUserIds));
          }
        }
      } else {
        const status = groupRes.reason?.response?.status;
        if (status === 403 || status === 404) {
          toast.error(
            status === 404
              ? t('groups.toasts.groupDeletedNotice')
              : t('groups.toasts.removedFromGroupNotice')
          );
          setActiveGroup(null);
          fetchGroups({ silent: true });
          navigate('/groups', { replace: true });
          return;
        }
      }

      if (msgRes.status === 'fulfilled') {
        const payload = msgRes.value;
        const freshMessages = Array.isArray(payload?.data) ? payload.data : [];
        const freshHasMore = Boolean(payload?.hasMore);
        const { keptOlder } = syncMessagesOnReconnect(
          messagesRef.current,
          freshMessages,
          freshHasMore
        );
        setMessages((prev) =>
          syncMessagesOnReconnect(prev, freshMessages, freshHasMore).messages
        );
        if (!keptOlder) {
          setNextCursor(payload?.nextCursor || null);
          setHasMore(freshHasMore);
        }
      }

      if (docRes.status === 'fulfilled') {
        setDocuments(Array.isArray(docRes.value?.data) ? docRes.value.data : []);
      }

      if (bookingRes.status === 'fulfilled') {
        setBookings(Array.isArray(bookingRes.value?.data) ? bookingRes.value.data : []);
      }
    },
    [t, fetchGroups, navigate]
  );

  // Load groups on mount
  useEffect(() => {
    fetchGroups();
  }, [fetchGroups]);

  // Helper callbacks shared by Chat, Documents, and Socket handlers
  const handleUpsertMessage = useCallback((msg) => {
    if (!msg?.id) return;
    if (msg.groupId === activeGroupIdRef.current) {
      setMessages((prev) => upsertSortedMessage(prev, msg));
    }
    setGroups((prev) => {
      const idx = prev.findIndex((g) => g.id === msg.groupId);
      if (idx === -1) return prev;
      const next = [...prev];
      const current = next[idx];
      const isCurrentActive = msg.groupId === activeGroupIdRef.current;
      const isAlreadySame = current.lastMessage?.id === msg.id;
      next[idx] = {
        ...current,
        lastMessage: msg,
        updatedAt: msg.createdAt || current.updatedAt,
        unreadCount: isCurrentActive
          ? 0
          : !isAlreadySame && msg.senderId !== currentUserIdRef.current
            ? (current.unreadCount || 0) + 1
            : current.unreadCount || 0,
      };
      return sortGroupsByActivity(next);
    });
  }, []);

  const handleMessageUpdated = useCallback((updatedMsg) => {
    if (!updatedMsg?.id) return;
    if (updatedMsg.groupId !== activeGroupIdRef.current) return;
    setMessages((prev) =>
      prev.map((m) => (m.id === updatedMsg.id ? { ...m, ...updatedMsg } : m))
    );
    setActiveGroup((prev) =>
      prev
        ? { ...prev, pinnedMessages: upsertPinnedMessage(prev.pinnedMessages, updatedMsg) }
        : prev
    );
  }, []);

  const handleMessageDeleted = useCallback(
    (messageId, groupId = activeGroupIdRef.current) => {
      if (!messageId) return;
      if (groupId === activeGroupIdRef.current) {
        setMessages((prev) => prev.filter((m) => m.id !== messageId));
        setActiveGroup((prev) =>
          prev
            ? {
                ...prev,
                pinnedMessages: (prev.pinnedMessages || []).filter((pm) => pm.id !== messageId),
              }
            : prev
        );
      }
      fetchGroups({ silent: true });
    },
    [fetchGroups]
  );

  const handleDocumentAdded = useCallback((doc, groupId = activeGroupIdRef.current) => {
    if (!doc?.id) return;
    if (groupId !== activeGroupIdRef.current) return;
    setDocuments((prev) => upsertDocument(prev, doc));
  }, []);

  const handleDocumentDeleted = useCallback((documentId, groupId = activeGroupIdRef.current) => {
    if (!documentId || groupId !== activeGroupIdRef.current) return;
    setDocuments((prev) => prev.filter((d) => d.id !== documentId));
    setMessages((prev) =>
      prev.map((m) =>
        m.documentId === documentId || m.document?.id === documentId
          ? { ...m, documentId: null, document: null }
          : m
      )
    );
  }, []);

  const handleTypingChange = useCallback((isTyping, explicitGroupId) => {
    const targetId = explicitGroupId || activeGroupIdRef.current;
    const socket = getSocket();
    if (!targetId || !socket || !socket.connected) return;
    socket.emit('group:typing', { groupId: targetId, isTyping: Boolean(isTyping) });
  }, []);

  // Connect Socket.IO once for GroupsPage and bind all group events
  useEffect(() => {
    const socket = connectSocket();
    if (!socket) return undefined;

    if (socket.connected) {
      hasConnectedOnceRef.current = true;
    }

    const joinActiveGroup = ({ resync = false } = {}) => {
      const currentId = activeGroupIdRef.current;
      if (!currentId || pendingSelfRemovalGroupIdRef.current === currentId) return;
      socket.emit('group:join', { groupId: currentId }, (ack) => {
        if (
          activeGroupIdRef.current !== currentId ||
          pendingSelfRemovalGroupIdRef.current === currentId
        ) {
          return;
        }
        if (ack?.ok) {
          if (Array.isArray(ack.onlineUserIds)) {
            setOnlineUserIds(ack.onlineUserIds);
          }
          if (resync) {
            resyncActiveGroup(currentId);
            fetchGroups({ silent: true });
          }
        } else {
          refreshActiveGroupDetails(currentId, { handleRemoval: true });
        }
      });
    };

    const onConnect = () => {
      const isReconnect = hasConnectedOnceRef.current || wasDisconnectedRef.current;
      hasConnectedOnceRef.current = true;
      wasDisconnectedRef.current = false;
      socketErrorShownRef.current = false;
      joinActiveGroup({ resync: isReconnect });
    };

    const onDisconnect = () => {
      wasDisconnectedRef.current = true;
    };

    const onConnectError = () => {
      wasDisconnectedRef.current = true;
      if (!socketErrorShownRef.current) {
        socketErrorShownRef.current = true;
        toast.error(t('groups.toasts.socketConnectionError'));
      }
    };

    const onMessage = (msg) => {
      if (!msg?.id) return;
      handleUpsertMessage(msg);

      if (msg.groupId === activeGroupIdRef.current && msg.senderId !== currentUserIdRef.current) {
        socket.emit('group:mark_read', { groupId: msg.groupId });
      }

      if (msg.groupId === activeGroupIdRef.current && msg.senderId) {
        const existingTimer = typingTimersRef.current.get(msg.senderId);
        if (existingTimer) {
          clearTimeout(existingTimer);
          typingTimersRef.current.delete(msg.senderId);
        }
        setTypingMap((prev) => {
          if (!prev[msg.senderId]) return prev;
          const next = { ...prev };
          delete next[msg.senderId];
          return next;
        });
      }
    };

    const onMessageUpdated = (msg) => {
      handleMessageUpdated(msg);
    };

    const onMessageDeleted = (payload) => {
      if (!payload?.messageId) return;
      handleMessageDeleted(payload.messageId, payload.groupId);
    };

    const onDocumentAdded = (payload) => {
      const doc = payload?.document || payload;
      const targetGroupId = payload?.groupId || doc?.groupId;
      if (doc?.id && targetGroupId) {
        handleDocumentAdded(doc, targetGroupId);
      }
    };

    const onDocumentDeleted = (payload) => {
      if (!payload?.documentId || !payload?.groupId) return;
      handleDocumentDeleted(payload.documentId, payload.groupId);
    };

    const onPresence = (payload) => {
      if (
        payload?.groupId === activeGroupIdRef.current &&
        Array.isArray(payload.onlineUserIds)
      ) {
        setOnlineUserIds(payload.onlineUserIds);
      }
    };

    const onTyping = (payload) => {
      if (!payload || payload.groupId !== activeGroupIdRef.current) return;
      if (!payload.userId || payload.userId === currentUserIdRef.current) return;

      const existingTimer = typingTimersRef.current.get(payload.userId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        typingTimersRef.current.delete(payload.userId);
      }

      if (payload.isTyping) {
        setTypingMap((prev) => ({
          ...prev,
          [payload.userId]: payload.fullName || '...',
        }));
        const timer = setTimeout(() => {
          typingTimersRef.current.delete(payload.userId);
          setTypingMap((prev) => {
            if (!prev[payload.userId]) return prev;
            const next = { ...prev };
            delete next[payload.userId];
            return next;
          });
        }, 5000);
        typingTimersRef.current.set(payload.userId, timer);
      } else {
        setTypingMap((prev) => {
          if (!prev[payload.userId]) return prev;
          const next = { ...prev };
          delete next[payload.userId];
          return next;
        });
      }
    };

    const onMembersUpdated = (payload) => {
      const targetGroupId = payload?.groupId;
      if (targetGroupId && pendingSelfRemovalGroupIdRef.current === targetGroupId) {
        return;
      }
      if (payload?.deleted && targetGroupId === activeGroupIdRef.current) {
        toast.error(t('groups.toasts.groupDeletedNotice'));
        setActiveGroup(null);
        setGroups((prev) => prev.filter((g) => g.id !== targetGroupId));
        navigate('/groups', { replace: true });
        return;
      }

      fetchGroups({ silent: true });
      if (targetGroupId && targetGroupId === activeGroupIdRef.current) {
        refreshActiveGroupDetails(targetGroupId, { handleRemoval: true });
      }
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on('group:message', onMessage);
    socket.on('group:message_updated', onMessageUpdated);
    socket.on('group:message_deleted', onMessageDeleted);
    socket.on('group:document_added', onDocumentAdded);
    socket.on('group:document_deleted', onDocumentDeleted);
    socket.on('group:presence', onPresence);
    socket.on('group:typing', onTyping);
    socket.on('group:members_updated', onMembersUpdated);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('group:message', onMessage);
      socket.off('group:message_updated', onMessageUpdated);
      socket.off('group:message_deleted', onMessageDeleted);
      socket.off('group:document_added', onDocumentAdded);
      socket.off('group:document_deleted', onDocumentDeleted);
      socket.off('group:presence', onPresence);
      socket.off('group:typing', onTyping);
      socket.off('group:members_updated', onMembersUpdated);
      clearTypingTimers();
    };
  }, [
    t,
    navigate,
    fetchGroups,
    refreshActiveGroupDetails,
    resyncActiveGroup,
    handleUpsertMessage,
    handleMessageUpdated,
    handleMessageDeleted,
    handleDocumentAdded,
    handleDocumentDeleted,
    clearTypingTimers,
  ]);

  // Join/leave socket room and load all active group data whenever routeGroupId changes
  useEffect(() => {
    clearTypingTimers();

    if (!routeGroupId || pendingSelfRemovalGroupIdRef.current !== routeGroupId) {
      pendingSelfRemovalGroupIdRef.current = null;
    }

    if (!routeGroupId) {
      setActiveGroup(null);
      setMessages([]);
      setNextCursor(null);
      setHasMore(false);
      setDocuments([]);
      setBookings([]);
      setOnlineUserIds([]);
      setActiveTab('chat');
      return undefined;
    }

    const seq = ++loadSeqRef.current;
    const socket = getSocket() || connectSocket();

    setActiveTab('chat');
    setActiveGroup(null);
    setMessages([]);
    setNextCursor(null);
    setHasMore(false);
    setDocuments([]);
    setBookings([]);
    setOnlineUserIds([]);
    setIsLoadingGroup(true);
    setIsLoadingMessages(true);
    setIsLoadingDocs(true);
    setIsLoadingBookings(true);

    // Join Socket.IO room for this group
    if (socket && socket.connected) {
      socket.emit('group:join', { groupId: routeGroupId }, (ack) => {
        if (
          loadSeqRef.current !== seq ||
          pendingSelfRemovalGroupIdRef.current === routeGroupId
        ) {
          return;
        }
        if (ack?.ok) {
          if (Array.isArray(ack.onlineUserIds)) {
            setOnlineUserIds(ack.onlineUserIds);
          }
        } else {
          refreshActiveGroupDetails(routeGroupId, { handleRemoval: true });
        }
      });
    }

    // Clear unread count locally on open
    setGroups((prev) =>
      prev.map((g) => (g.id === routeGroupId ? { ...g, unreadCount: 0 } : g))
    );

    const loadAll = async () => {
      try {
        const groupRes = await groupService.getGroup(routeGroupId);
        if (loadSeqRef.current !== seq) return;
        const details = groupRes?.data;
        setActiveGroup(details || null);
        if (Array.isArray(details?.onlineUserIds)) {
          setOnlineUserIds((prev) => (prev.length > 0 ? prev : details.onlineUserIds));
        }
      } catch (err) {
        if (
          loadSeqRef.current !== seq ||
          pendingSelfRemovalGroupIdRef.current === routeGroupId
        ) {
          return;
        }
        const status = err?.response?.status;
        if (status === 403 || status === 404) {
          toast.error(
            status === 404
              ? t('groups.toasts.groupDeletedNotice')
              : t('groups.toasts.removedFromGroupNotice')
          );
          fetchGroups({ silent: true });
          navigate('/groups', { replace: true });
          return;
        }
        toast.error(err?.response?.data?.message || t('groups.toasts.loadGroupError'));
      } finally {
        if (loadSeqRef.current === seq) {
          setIsLoadingGroup(false);
        }
      }

      const [msgRes, docRes, bookingRes] = await Promise.allSettled([
        groupService.getMessages(routeGroupId, { limit: 50 }),
        groupService.getDocuments(routeGroupId),
        groupService.getGroupBookings(routeGroupId),
      ]);

      if (loadSeqRef.current !== seq) return;

      if (msgRes.status === 'fulfilled') {
        const payload = msgRes.value;
        setMessages(Array.isArray(payload?.data) ? payload.data : []);
        setNextCursor(payload?.nextCursor || null);
        setHasMore(Boolean(payload?.hasMore));
      }
      setIsLoadingMessages(false);

      if (docRes.status === 'fulfilled') {
        setDocuments(Array.isArray(docRes.value?.data) ? docRes.value.data : []);
      }
      setIsLoadingDocs(false);

      if (bookingRes.status === 'fulfilled') {
        setBookings(Array.isArray(bookingRes.value?.data) ? bookingRes.value.data : []);
      }
      setIsLoadingBookings(false);

      if (
        msgRes.status === 'rejected' ||
        docRes.status === 'rejected' ||
        bookingRes.status === 'rejected'
      ) {
        toast.error(t('groups.toasts.loadGroupError'));
      }
    };

    loadAll();

    return () => {
      const currentSocket = getSocket();
      if (currentSocket && currentSocket.connected) {
        currentSocket.emit('group:leave', { groupId: routeGroupId });
      }
    };
  }, [routeGroupId, t, navigate, fetchGroups, refreshActiveGroupDetails, clearTypingTimers]);

  const handleLoadOlderMessages = useCallback(async () => {
    if (!routeGroupId || !nextCursor || isLoadingOlder) return false;
    const seq = loadSeqRef.current;
    setIsLoadingOlder(true);
    try {
      const res = await groupService.getMessages(routeGroupId, {
        cursor: nextCursor,
        limit: 50,
      });
      if (loadSeqRef.current !== seq) return false;
      const older = Array.isArray(res?.data) ? res.data : [];
      const seen = new Set(messagesRef.current.map((m) => m.id));
      const uniqueOlder = older.filter((m) => !seen.has(m.id));
      if (uniqueOlder.length > 0) {
        setMessages((prev) => {
          const prevSeen = new Set(prev.map((m) => m.id));
          const toPrepend = older.filter((m) => !prevSeen.has(m.id));
          return toPrepend.length > 0 ? [...toPrepend, ...prev] : prev;
        });
      }
      setNextCursor(res?.nextCursor || null);
      setHasMore(Boolean(res?.hasMore));
      return uniqueOlder.length > 0;
    } catch (err) {
      toast.error(err?.response?.data?.message || t('groups.toasts.loadGroupError'));
      return false;
    } finally {
      if (loadSeqRef.current === seq) {
        setIsLoadingOlder(false);
      }
    }
  }, [routeGroupId, nextCursor, isLoadingOlder, t]);

  const handleGroupCreated = useCallback(
    async (createdGroup) => {
      await fetchGroups({ silent: true });
      if (createdGroup?.id) {
        navigate(`/groups/${createdGroup.id}`);
      }
    },
    [fetchGroups, navigate]
  );

  const handleGroupUpdated = useCallback(
    (updatedGroup) => {
      if (!updatedGroup?.id) return;
      setActiveGroup((prev) =>
        prev && prev.id === updatedGroup.id
          ? { ...prev, name: updatedGroup.name, description: updatedGroup.description }
          : prev
      );
      setGroups((prev) =>
        prev.map((g) =>
          g.id === updatedGroup.id
            ? { ...g, name: updatedGroup.name, description: updatedGroup.description }
            : g
        )
      );
    },
    []
  );

  const handleConfirmDeleteGroup = async () => {
    if (!activeGroup?.id || isDeletingGroup) return;
    const deletedId = activeGroup.id;
    pendingSelfRemovalGroupIdRef.current = deletedId;
    setIsDeletingGroup(true);
    try {
      await groupService.deleteGroup(deletedId);
      loadSeqRef.current += 1;
      activeGroupIdRef.current = null;
      toast.success(t('groups.toasts.deleteSuccess'));
      setIsDeleteOpen(false);
      setActiveGroup(null);
      setGroups((prev) => prev.filter((g) => g.id !== deletedId));
      navigate('/groups', { replace: true });
    } catch (err) {
      pendingSelfRemovalGroupIdRef.current = null;
      toast.error(err?.response?.data?.message || t('groups.toasts.deleteError'));
    } finally {
      setIsDeletingGroup(false);
    }
  };

  const handleConfirmLeaveGroup = async () => {
    if (!activeGroup?.id || !user?.id || isLeavingGroup) return;
    const leftId = activeGroup.id;
    pendingSelfRemovalGroupIdRef.current = leftId;
    setIsLeavingGroup(true);
    try {
      await groupService.removeMember(leftId, user.id);
      loadSeqRef.current += 1;
      activeGroupIdRef.current = null;
      toast.success(t('groups.toasts.leaveGroupSuccess'));
      setIsLeaveOpen(false);
      setActiveGroup(null);
      setGroups((prev) => prev.filter((g) => g.id !== leftId));
      navigate('/groups', { replace: true });
    } catch (err) {
      pendingSelfRemovalGroupIdRef.current = null;
      toast.error(err?.response?.data?.message || t('groups.toasts.removeMemberError'));
    } finally {
      setIsLeavingGroup(false);
    }
  };

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.name?.toLowerCase().includes(q) || g.description?.toLowerCase().includes(q)
    );
  }, [groups, groupSearch]);

  const typingUsers = useMemo(
    () => Object.entries(typingMap).map(([userId, fullName]) => ({ userId, fullName })),
    [typingMap]
  );

  const isOwner = activeGroup?.currentUserRole === 'owner';
  const canDeleteGroup = isOwner || user?.role === 'admin';
  const memberCount = activeGroup?.members?.length ?? activeGroup?._count?.members ?? 0;
  const ownerCount = useMemo(
    () => (activeGroup?.members || []).filter((m) => m.role === 'owner').length,
    [activeGroup?.members]
  );
  const isSoleOwner = isOwner && ownerCount <= 1;

  return (
    <div
      className={`groups-workspace ${routeGroupId ? 'groups-workspace--detail' : 'groups-workspace--list'}`}
    >
      {/* Left Pane: Group List */}
      <aside className="groups-sidebar" aria-label={t('groups.title')}>
        <div className="groups-sidebar__header">
          <div className="groups-sidebar__title-row">
            <h1 className="groups-sidebar__title">{t('groups.title')}</h1>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => setIsCreateOpen(true)}
            >
              <FiPlus size={14} />
              <span>{t('groups.createGroup')}</span>
            </button>
          </div>
          <div className="group-search-box">
            <FiSearch className="group-search-box__icon" size={15} />
            <input
              type="text"
              className="form-input group-search-box__input"
              value={groupSearch}
              onChange={(e) => setGroupSearch(e.target.value)}
              placeholder={t('groups.searchGroupsPlaceholder')}
              aria-label={t('groups.searchGroupsPlaceholder')}
            />
          </div>
        </div>

        <div className="groups-sidebar__list">
          {isLoadingGroups ? (
            <div className="group-pane-state group-pane-state--compact">
              <span>{t('groups.loadingGroups')}</span>
            </div>
          ) : groups.length === 0 ? (
            <div className="group-pane-state group-pane-state--compact">
              <div className="group-pane-state__icon">
                <FiUsers size={24} />
              </div>
              <p className="group-pane-state__title">{t('groups.noGroups')}</p>
              <p className="group-pane-state__desc">{t('groups.noGroupsDesc')}</p>
            </div>
          ) : filteredGroups.length === 0 ? (
            <div className="group-pane-state group-pane-state--compact">
              <p className="group-pane-state__desc">{t('groups.noSearchResults')}</p>
            </div>
          ) : (
            filteredGroups.map((group) => {
              const isSelected = group.id === routeGroupId;
              const unread = group.unreadCount || 0;
              const lastTime = formatListTimestamp(
                group.lastMessage?.createdAt || group.updatedAt,
                locale,
                t
              );

              return (
                <button
                  key={group.id}
                  type="button"
                  className={`group-list-item ${isSelected ? 'group-list-item--active' : ''}`}
                  onClick={() => navigate(`/groups/${group.id}`)}
                >
                  <div className="group-monogram">{getInitials(group.name)}</div>
                  <div className="group-list-item__body">
                    <div className="group-list-item__top">
                      <span className="group-list-item__name">{group.name}</span>
                      {lastTime && <span className="group-list-item__time">{lastTime}</span>}
                    </div>
                    <div className="group-list-item__bottom">
                      <span className="group-list-item__preview">
                        {formatLastMessagePreview(group.lastMessage, t)}
                      </span>
                      {unread > 0 && (
                        <span
                          className="group-unread-badge"
                          aria-label={t('groups.unreadCount', { count: unread })}
                        >
                          {unread > 99 ? '99+' : unread}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Pane: Active Group Workspace */}
      <section className="groups-main">
        {!routeGroupId ? (
          <div className="group-pane-state group-pane-state--hero">
            <div className="group-pane-state__icon">
              <FiUsers size={34} />
            </div>
            <h2 className="group-pane-state__title">{t('groups.selectGroupPrompt')}</h2>
            <p className="group-pane-state__desc">{t('groups.selectGroupPromptDesc')}</p>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => setIsCreateOpen(true)}
            >
              <FiPlus size={16} />
              <span>{t('groups.createGroup')}</span>
            </button>
          </div>
        ) : isLoadingGroup && !activeGroup ? (
          <div className="group-pane-state group-pane-state--hero">
            <span>{t('common.loading')}</span>
          </div>
        ) : !activeGroup ? (
          <div className="group-pane-state group-pane-state--hero">
            <span>{t('groups.toasts.loadGroupError')}</span>
          </div>
        ) : (
          <>
            {/* Workspace Header */}
            <header className="groups-header">
              <div className="groups-header__left">
                <button
                  type="button"
                  className="group-icon-btn groups-header__back"
                  onClick={() => navigate('/groups')}
                  aria-label={t('common.back')}
                >
                  <FiArrowLeft size={18} />
                </button>
                <div className="group-monogram group-monogram--lg">
                  {getInitials(activeGroup.name)}
                </div>
                <div className="groups-header__meta">
                  <h2 className="groups-header__title">{activeGroup.name}</h2>
                  {activeGroup.description && (
                    <p className="groups-header__desc" title={activeGroup.description}>
                      {activeGroup.description}
                    </p>
                  )}
                  <div className="groups-header__stats">
                    <span className="groups-header__stat">
                      <FiUsers size={13} />
                      <span>{t('groups.header.memberCount', { count: memberCount })}</span>
                    </span>
                    <span className="groups-header__stat groups-header__stat--online">
                      <span className="group-online-dot" aria-hidden="true" />
                      <span>
                        {t('groups.header.onlineCount', { count: onlineUserIds.length })}
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              <div className="groups-header__actions">
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={() => navigate(`/bookings/new?groupId=${activeGroup.id}`)}
                >
                  <FiCalendar size={14} />
                  <span className="groups-header__cta-label">
                    {t('groups.meetings.bookForGroup')}
                  </span>
                </button>
                {isOwner && (
                  <button
                    type="button"
                    className="group-icon-btn"
                    onClick={() => setIsEditOpen(true)}
                    title={t('groups.header.editGroup')}
                    aria-label={t('groups.header.editGroup')}
                  >
                    <FiEdit2 size={16} />
                  </button>
                )}
                <button
                  type="button"
                  className="group-icon-btn"
                  onClick={() => setIsLeaveOpen(true)}
                  title={t('groups.header.leaveGroup')}
                  aria-label={t('groups.header.leaveGroup')}
                >
                  <FiLogOut size={16} />
                </button>
                {canDeleteGroup && (
                  <button
                    type="button"
                    className="group-icon-btn group-icon-btn--danger"
                    onClick={() => setIsDeleteOpen(true)}
                    title={t('groups.header.deleteGroup')}
                    aria-label={t('groups.header.deleteGroup')}
                  >
                    <FiTrash2 size={16} />
                  </button>
                )}
              </div>
            </header>

            {/* Tab Navigation */}
            <nav className="groups-tabs" role="tablist" aria-label={activeGroup.name}>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'chat'}
                className={`groups-tab ${activeTab === 'chat' ? 'groups-tab--active' : ''}`}
                onClick={() => setActiveTab('chat')}
              >
                <FiMessageSquare size={15} />
                <span>{t('groups.tabs.chat')}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'documents'}
                className={`groups-tab ${activeTab === 'documents' ? 'groups-tab--active' : ''}`}
                onClick={() => setActiveTab('documents')}
              >
                <FiFileText size={15} />
                <span>{t('groups.tabs.documents')}</span>
                {documents.length > 0 && (
                  <span className="groups-tab__count">{documents.length}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'meetings'}
                className={`groups-tab ${activeTab === 'meetings' ? 'groups-tab--active' : ''}`}
                onClick={() => setActiveTab('meetings')}
              >
                <FiCalendar size={15} />
                <span>{t('groups.tabs.meetings')}</span>
                {bookings.length > 0 && (
                  <span className="groups-tab__count">{bookings.length}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'members'}
                className={`groups-tab ${activeTab === 'members' ? 'groups-tab--active' : ''}`}
                onClick={() => setActiveTab('members')}
              >
                <FiUsers size={15} />
                <span>{t('groups.tabs.members')}</span>
                <span className="groups-tab__count">{memberCount}</span>
              </button>
            </nav>

            {/* Active Tab Content */}
            <div className="groups-tab-body" role="tabpanel">
              {activeTab === 'chat' && (
                <GroupChatTab
                  groupId={activeGroup.id}
                  messages={messages}
                  pinnedMessages={activeGroup.pinnedMessages || []}
                  hasMore={hasMore}
                  isLoading={isLoadingMessages}
                  isLoadingOlder={isLoadingOlder}
                  onLoadOlder={handleLoadOlderMessages}
                  onMessageSent={handleUpsertMessage}
                  onDocumentUploaded={(doc) => handleDocumentAdded(doc, activeGroup.id)}
                  onMessageUpdated={handleMessageUpdated}
                  onMessageDeleted={(msgId) => handleMessageDeleted(msgId, activeGroup.id)}
                  onTypingChange={handleTypingChange}
                  typingUsers={typingUsers}
                  currentUserId={user?.id}
                  currentUserRole={activeGroup.currentUserRole}
                />
              )}
              {activeTab === 'documents' && (
                <GroupDocumentsTab
                  groupId={activeGroup.id}
                  documents={documents}
                  isLoading={isLoadingDocs}
                  onUploaded={(doc, msg) => {
                    handleDocumentAdded(doc, activeGroup.id);
                    if (msg) handleUpsertMessage(msg);
                  }}
                  onDeleted={(docId) => handleDocumentDeleted(docId, activeGroup.id)}
                  currentUserId={user?.id}
                  currentUserRole={activeGroup.currentUserRole}
                  systemRole={user?.role}
                />
              )}
              {activeTab === 'meetings' && (
                <GroupMeetingsTab
                  groupId={activeGroup.id}
                  bookings={bookings}
                  isLoading={isLoadingBookings}
                />
              )}
              {activeTab === 'members' && (
                <GroupMembersTab
                  group={activeGroup}
                  onlineUserIds={onlineUserIds}
                  currentUserId={user?.id}
                  currentUserRole={activeGroup.currentUserRole}
                  onMembersChanged={() => {
                    refreshActiveGroupDetails(activeGroup.id, { handleRemoval: true });
                    fetchGroups({ silent: true });
                  }}
                  onRequestLeave={() => setIsLeaveOpen(true)}
                />
              )}
            </div>
          </>
        )}
      </section>

      {/* Create Group Modal */}
      <CreateGroupModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onSaved={handleGroupCreated}
        mode="create"
      />

      {/* Edit Group Modal */}
      <CreateGroupModal
        isOpen={isEditOpen}
        onClose={() => setIsEditOpen(false)}
        onSaved={handleGroupUpdated}
        mode="edit"
        initialGroup={activeGroup}
      />

      {/* Delete Group Confirmation */}
      <Modal
        isOpen={isDeleteOpen}
        onClose={() => !isDeletingGroup && setIsDeleteOpen(false)}
        title={t('groups.deleteModal.title')}
      >
        <div className="confirm-dialog">
          <p className="confirm-dialog__message">
            {t('groups.deleteModal.description', { name: activeGroup?.name || '' })}
          </p>
          <div className="confirm-dialog__actions">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => setIsDeleteOpen(false)}
              disabled={isDeletingGroup}
            >
              {t('groups.deleteModal.cancel')}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={handleConfirmDeleteGroup}
              disabled={isDeletingGroup}
            >
              {isDeletingGroup
                ? t('groups.deleteModal.deleting')
                : t('groups.deleteModal.confirmBtn')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Leave Group Confirmation (Header button) */}
      <Modal
        isOpen={isLeaveOpen}
        onClose={() => !isLeavingGroup && setIsLeaveOpen(false)}
        title={t('groups.members.leaveConfirmTitle')}
      >
        <div className="confirm-dialog">
          <p className="confirm-dialog__message">
            {t('groups.members.leaveConfirmMessage', { name: activeGroup?.name || '' })}
          </p>
          {isSoleOwner && (
            <p className="group-modal-note">{t('groups.members.leaveLastOwnerNote')}</p>
          )}
          <div className="confirm-dialog__actions">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => setIsLeaveOpen(false)}
              disabled={isLeavingGroup}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={handleConfirmLeaveGroup}
              disabled={isLeavingGroup}
            >
              {isLeavingGroup ? t('groups.deleteModal.deleting') : t('groups.members.leaveGroup')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default GroupsPage;
