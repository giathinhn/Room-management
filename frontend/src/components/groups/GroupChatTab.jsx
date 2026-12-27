import { useState, useEffect, useRef, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  FiBookmark,
  FiChevronDown,
  FiChevronUp,
  FiTrash2,
  FiPaperclip,
  FiSend,
  FiDownload,
  FiCalendar,
  FiClock,
  FiMapPin,
  FiFileText,
  FiImage,
  FiArchive,
  FiFile,
  FiMessageSquare,
  FiExternalLink,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import Modal from '../common/Modal';
import groupService from '../../services/group.service';
import { translateRoom } from '../../utils/roomTranslate';

const MAX_MESSAGE_LENGTH = 2000;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ACCEPTED_FILE_TYPES =
  '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,.zip';

const resolveAvatarUrl = (avatar) => {
  if (!avatar) return null;
  if (/^https?:\/\//i.test(avatar)) return avatar;
  const base = import.meta.env.DEV ? (import.meta.env.VITE_API_URL || 'http://localhost:5000') : '';
  return `${base}${avatar}`;
};

const getInitials = (name) => {
  if (!name) return '?';
  return name
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
};

const formatFileSize = (bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const getFileExtension = (name) => {
  if (!name || !name.includes('.')) return 'FILE';
  return name.split('.').pop().slice(0, 5).toUpperCase();
};

const getFileIcon = (mimeType = '', name = '') => {
  const lower = `${mimeType} ${name}`.toLowerCase();
  if (lower.includes('image') || /\.(png|jpe?g|webp)$/.test(lower)) return <FiImage size={18} />;
  if (lower.includes('zip') || /\.zip$/.test(lower)) return <FiArchive size={18} />;
  if (lower.includes('pdf') || /\.(pdf|docx?|pptx?|xlsx?|txt|md|csv)$/.test(lower)) {
    return <FiFileText size={18} />;
  }
  return <FiFile size={18} />;
};

const formatTime = (dateValue, locale) => {
  if (!dateValue) return '';
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(
    date
  );
};

const getDateKey = (dateValue) => {
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
};

const formatDateLabel = (dateValue, locale, t) => {
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (getDateKey(date) === getDateKey(today)) return t('groups.today');
  if (getDateKey(date) === getDateKey(yesterday)) return t('groups.yesterday');
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
};

const formatBookingWindow = (booking, locale) => {
  if (!booking?.startTime) return '';
  const start = new Date(booking.startTime);
  const end = booking.endTime ? new Date(booking.endTime) : null;
  if (Number.isNaN(start.getTime())) return '';

  const timeFmt = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const dateFmt = new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timeRange =
    end && !Number.isNaN(end.getTime())
      ? `${timeFmt.format(start)}–${timeFmt.format(end)}`
      : timeFmt.format(start);
  return `${timeRange} · ${dateFmt.format(start)}`;
};

/**
 * GroupChatTab — real-time group chat feed with collapsible pinned messages,
 * text + file attachment + clickable system meeting cards, hover actions,
 * pagination for older messages, live typing indicator, and file-attach composer.
 */
function GroupChatTab({
  groupId,
  messages,
  pinnedMessages,
  hasMore,
  isLoading,
  isLoadingOlder,
  onLoadOlder,
  onMessageSent,
  onDocumentUploaded,
  onMessageUpdated,
  onMessageDeleted,
  onTypingChange,
  typingUsers,
  currentUserId,
  currentUserRole,
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language?.startsWith('en') ? 'en-US' : 'vi-VN';
  const isOwner = currentUserRole === 'owner';

  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [pendingDeleteMsg, setPendingDeleteMsg] = useState(null);
  const [isDeletingMsg, setIsDeletingMsg] = useState(false);
  const [downloadingDocId, setDownloadingDocId] = useState(null);

  const feedRef = useRef(null);
  const fileInputRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const isTypingRef = useRef(false);
  const prevGroupIdRef = useRef(groupId);
  const prevScrollSnapshotRef = useRef(null);
  const shouldScrollBottomRef = useRef(true);
  const prevLastMessageIdRef = useRef(null);

  // Reset draft & typing when switching groups
  useEffect(() => {
    if (prevGroupIdRef.current !== groupId) {
      if (isTypingRef.current) {
        onTypingChange?.(false, prevGroupIdRef.current);
        isTypingRef.current = false;
      }
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      prevGroupIdRef.current = groupId;
      prevScrollSnapshotRef.current = null;
      setDraft('');
      setPinnedExpanded(false);
      setPendingDeleteMsg(null);
      shouldScrollBottomRef.current = true;
      prevLastMessageIdRef.current = null;
    }
  }, [groupId, onTypingChange]);

  // Clear typing timer on unmount
  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }
      if (isTypingRef.current) {
        onTypingChange?.(false, prevGroupIdRef.current);
        isTypingRef.current = false;
      }
    };
  }, [onTypingChange]);

  // Preserve scroll position when prepending older messages or scroll to bottom on new ones
  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;

    const firstMsg = messages[0];
    const firstMsgId = firstMsg?.id || null;
    const lastMsg = messages[messages.length - 1];
    const lastMsgId = lastMsg?.id || null;
    const snapshot = prevScrollSnapshotRef.current;

    if (
      snapshot &&
      snapshot.groupId === groupId &&
      firstMsgId &&
      firstMsgId !== snapshot.firstMessageId
    ) {
      prevScrollSnapshotRef.current = null;
      requestAnimationFrame(() => {
        if (feedRef.current && prevGroupIdRef.current === snapshot.groupId) {
          feedRef.current.scrollTop =
            feedRef.current.scrollHeight - snapshot.scrollHeight + snapshot.scrollTop;
        }
      });
    } else if (
      lastMsgId !== prevLastMessageIdRef.current &&
      (shouldScrollBottomRef.current || lastMsg?.senderId === currentUserId)
    ) {
      requestAnimationFrame(() => {
        if (feedRef.current) {
          feedRef.current.scrollTop = feedRef.current.scrollHeight;
        }
      });
    }

    prevLastMessageIdRef.current = lastMsgId;
  }, [messages, currentUserId, groupId]);

  const handleFeedScroll = () => {
    const feed = feedRef.current;
    if (!feed) return;
    const distanceFromBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
    shouldScrollBottomRef.current = distanceFromBottom < 140;
  };

  const handleLoadOlderClick = async () => {
    if (isLoadingOlder) return;
    const feed = feedRef.current;
    const firstMessageId = messages[0]?.id || null;
    const activeId = groupId;
    if (feed && firstMessageId) {
      prevScrollSnapshotRef.current = {
        groupId: activeId,
        firstMessageId,
        scrollHeight: feed.scrollHeight,
        scrollTop: feed.scrollTop,
      };
    }
    const didPrepend = await onLoadOlder?.();
    if (!didPrepend && prevScrollSnapshotRef.current?.groupId === activeId) {
      prevScrollSnapshotRef.current = null;
    }
  };

  const emitTypingStop = () => {
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }
    if (isTypingRef.current) {
      isTypingRef.current = false;
      onTypingChange?.(false);
    }
  };

  const handleDraftChange = (e) => {
    const value = e.target.value;
    setDraft(value);

    if (value.trim().length === 0) {
      emitTypingStop();
      return;
    }

    if (!isTypingRef.current) {
      isTypingRef.current = true;
      onTypingChange?.(true);
    }
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }
    typingTimeoutRef.current = setTimeout(() => {
      emitTypingStop();
    }, 2500);
  };

  const handleSend = async (e) => {
    e?.preventDefault();
    const content = draft.trim();
    if (!content || isSending || !groupId) return;

    if (content.length > MAX_MESSAGE_LENGTH) {
      toast.error(t('groups.chat.charLimitHint'));
      return;
    }

    setIsSending(true);
    emitTypingStop();
    try {
      const res = await groupService.sendMessage(groupId, { content });
      setDraft('');
      shouldScrollBottomRef.current = true;
      if (res?.data) {
        onMessageSent?.(res.data);
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || t('groups.toasts.sendMessageError'));
    } finally {
      setIsSending(false);
    }
  };

  const handleComposerKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleFileSelect = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !groupId || isUploading) return;

    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error(t('groups.toasts.fileTooLarge'));
      return;
    }

    setIsUploading(true);
    try {
      const res = await groupService.uploadDocument(groupId, file, true);
      toast.success(t('groups.toasts.uploadSuccess'));
      if (res?.data?.document) {
        onDocumentUploaded?.(res.data.document);
      }
      if (res?.data?.message) {
        shouldScrollBottomRef.current = true;
        onMessageSent?.(res.data.message);
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || t('groups.toasts.uploadError'));
    } finally {
      setIsUploading(false);
    }
  };

  const handleDownload = async (doc) => {
    if (!doc?.id || !groupId) return;
    setDownloadingDocId(doc.id);
    try {
      await groupService.downloadDocument(groupId, doc.id, doc.originalName);
    } catch {
      toast.error(t('groups.toasts.downloadError'));
    } finally {
      setDownloadingDocId(null);
    }
  };

  const handleTogglePin = async (msg) => {
    if (!msg?.id || !groupId) return;
    try {
      const res = await groupService.togglePinMessage(groupId, msg.id);
      if (res?.data) {
        onMessageUpdated?.(res.data);
        toast.success(
          res.data.isPinned ? t('groups.toasts.pinSuccess') : t('groups.toasts.unpinSuccess')
        );
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || t('groups.toasts.pinError'));
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDeleteMsg?.id || !groupId || isDeletingMsg) return;
    setIsDeletingMsg(true);
    try {
      await groupService.deleteMessage(groupId, pendingDeleteMsg.id);
      onMessageDeleted?.(pendingDeleteMsg.id);
      setPendingDeleteMsg(null);
      toast.success(t('groups.toasts.deleteMessageSuccess'));
    } catch (err) {
      toast.error(err?.response?.data?.message || t('groups.toasts.deleteMessageError'));
    } finally {
      setIsDeletingMsg(false);
    }
  };

  const typingText = useMemo(() => {
    if (!typingUsers || typingUsers.length === 0) return '';
    if (typingUsers.length === 1) {
      return t('groups.chat.typingOne', { name: typingUsers[0].fullName });
    }
    if (typingUsers.length === 2) {
      return t('groups.chat.typingTwo', {
        name1: typingUsers[0].fullName,
        name2: typingUsers[1].fullName,
      });
    }
    return t('groups.chat.typingMany', { count: typingUsers.length });
  }, [typingUsers, t]);

  // Group messages with date separator headers
  const feedEntries = useMemo(() => {
    const entries = [];
    let lastDateKey = null;

    for (const msg of messages) {
      const dateKey = getDateKey(msg.createdAt);
      if (dateKey && dateKey !== lastDateKey) {
        entries.push({
          kind: 'date',
          key: `date-${dateKey}`,
          label: formatDateLabel(msg.createdAt, locale, t),
        });
        lastDateKey = dateKey;
      }
      entries.push({ kind: 'message', key: msg.id, message: msg });
    }
    return entries;
  }, [messages, locale, t]);

  const canManageMessage = (msg) => isOwner || msg.senderId === currentUserId;

  return (
    <div className="group-chat">
      {/* Collapsible Pinned Messages Bar */}
      {pinnedMessages && pinnedMessages.length > 0 && (
        <div className="group-pinned-bar">
          <button
            type="button"
            className="group-pinned-bar__toggle"
            onClick={() => setPinnedExpanded((prev) => !prev)}
            aria-expanded={pinnedExpanded}
          >
            <span className="group-pinned-bar__summary">
              <FiBookmark size={14} className="group-pinned-bar__icon" />
              <span className="group-pinned-bar__title">
                {pinnedMessages.length === 1
                  ? t('groups.chat.pinnedTitle')
                  : t('groups.chat.pinnedCount', { count: pinnedMessages.length })}
              </span>
              {!pinnedExpanded && (
                <span className="group-pinned-bar__preview">{pinnedMessages[0].content}</span>
              )}
            </span>
            {pinnedExpanded ? <FiChevronUp size={16} /> : <FiChevronDown size={16} />}
          </button>

          {pinnedExpanded && (
            <div className="group-pinned-bar__list">
              {pinnedMessages.map((pm) => (
                <div key={pm.id} className="group-pinned-item">
                  <div className="group-pinned-item__body">
                    <span className="group-pinned-item__author">
                      {pm.sender?.fullName || ''}
                    </span>
                    <span className="group-pinned-item__content">{pm.content}</span>
                  </div>
                  {canManageMessage(pm) && (
                    <button
                      type="button"
                      className="group-icon-btn group-icon-btn--sm"
                      onClick={() => handleTogglePin(pm)}
                      title={t('groups.chat.unpin')}
                      aria-label={t('groups.chat.unpin')}
                    >
                      <FiBookmark size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Message Feed */}
      <div className="group-chat__feed" ref={feedRef} onScroll={handleFeedScroll}>
        {hasMore && (
          <div className="group-chat__load-older">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={handleLoadOlderClick}
              disabled={isLoadingOlder}
            >
              {isLoadingOlder ? t('groups.chat.loadingOlder') : t('groups.chat.loadOlder')}
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="group-pane-state">
            <span>{t('groups.chat.loadingMessages')}</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="group-pane-state">
            <div className="group-pane-state__icon">
              <FiMessageSquare size={28} />
            </div>
            <h4 className="group-pane-state__title">{t('groups.chat.emptyTitle')}</h4>
            <p className="group-pane-state__desc">{t('groups.chat.emptyDesc')}</p>
          </div>
        ) : (
          feedEntries.map((entry) => {
            if (entry.kind === 'date') {
              return (
                <div key={entry.key} className="group-date-divider">
                  <span>{entry.label}</span>
                </div>
              );
            }

            const msg = entry.message;
            const isOwn = msg.senderId === currentUserId;
            const canManage = canManageMessage(msg);

            if (msg.type === 'system') {
              const roomName = msg.booking?.room
                ? translateRoom(msg.booking.room, t)?.name
                : null;
              const bookingId = msg.bookingId || msg.booking?.id;
              return (
                <div key={msg.id} className="group-system-msg">
                  <div className="group-system-card">
                    <div className="group-system-card__header">
                      <span className="group-system-card__badge">
                        <FiCalendar size={13} />
                        <span>{t('groups.chat.systemMeetingLabel')}</span>
                      </span>
                      <span className="group-system-card__time">
                        {formatTime(msg.createdAt, locale)}
                      </span>
                    </div>
                    <p className="group-system-card__content">{msg.content}</p>
                    {msg.booking && (
                      <div className="group-system-card__meta">
                        {roomName && (
                          <span className="group-system-card__meta-item">
                            <FiMapPin size={12} />
                            <span>{roomName}</span>
                          </span>
                        )}
                        <span className="group-system-card__meta-item">
                          <FiClock size={12} />
                          <span>{formatBookingWindow(msg.booking, locale)}</span>
                        </span>
                        {msg.booking.status && (
                          <span className={`badge badge-${msg.booking.status}`}>
                            {t(`bookings.status.${msg.booking.status}`)}
                          </span>
                        )}
                      </div>
                    )}
                    {bookingId && (
                      <Link to={`/bookings/${bookingId}`} className="group-system-card__link">
                        <span>{t('groups.chat.viewBooking')}</span>
                        <FiExternalLink size={13} />
                      </Link>
                    )}
                  </div>
                </div>
              );
            }

            const avatarSrc = resolveAvatarUrl(msg.sender?.avatar);

            return (
              <div
                key={msg.id}
                className={`group-msg-row ${isOwn ? 'group-msg-row--own' : 'group-msg-row--other'}`}
              >
                {!isOwn && (
                  <div className="group-avatar group-avatar--sm group-msg-row__avatar">
                    {avatarSrc ? (
                      <img src={avatarSrc} alt="" className="group-avatar__img" />
                    ) : (
                      getInitials(msg.sender?.fullName)
                    )}
                  </div>
                )}

                <div className="group-msg-col">
                  <div className="group-msg-meta">
                    {!isOwn && (
                      <span className="group-msg-meta__sender">
                        {msg.sender?.fullName || ''}
                      </span>
                    )}
                    <span className="group-msg-meta__time">
                      {formatTime(msg.createdAt, locale)}
                    </span>
                    {msg.isPinned && (
                      <span className="group-msg-meta__pinned" title={t('groups.chat.pinnedTitle')}>
                        <FiBookmark size={11} />
                      </span>
                    )}
                  </div>

                  <div className="group-msg-bubble-wrap">
                    <div
                      className={`group-msg-bubble ${isOwn ? 'group-msg-bubble--own' : 'group-msg-bubble--other'}`}
                    >
                      {msg.document ? (
                        <div className="group-file-card">
                          <span className="group-file-card__icon">
                            {getFileIcon(msg.document.mimeType, msg.document.originalName)}
                          </span>
                          <div className="group-file-card__info">
                            <span className="group-file-card__name">
                              {msg.document.originalName}
                            </span>
                            <span className="group-file-card__meta">
                              {getFileExtension(msg.document.originalName)} ·{' '}
                              {formatFileSize(msg.document.sizeBytes)}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="group-icon-btn"
                            onClick={() => handleDownload(msg.document)}
                            disabled={downloadingDocId === msg.document.id}
                            title={t('groups.chat.downloadFile')}
                            aria-label={t('groups.chat.downloadFile')}
                          >
                            <FiDownload size={15} />
                          </button>
                        </div>
                      ) : null}

                      {msg.type !== 'file' && (
                        <p className="group-msg-bubble__text">{msg.content}</p>
                      )}
                      {msg.type === 'file' &&
                        msg.document &&
                        msg.content &&
                        msg.content !== msg.document.originalName && (
                          <p className="group-msg-bubble__text group-msg-bubble__caption">
                            {msg.content}
                          </p>
                        )}
                      {msg.type === 'file' && !msg.document && (
                        <p className="group-msg-bubble__text">{msg.content}</p>
                      )}
                    </div>

                    {canManage && (
                      <div className="group-msg-actions">
                        <button
                          type="button"
                          className={`group-icon-btn group-icon-btn--sm ${msg.isPinned ? 'group-icon-btn--active' : ''}`}
                          onClick={() => handleTogglePin(msg)}
                          title={msg.isPinned ? t('groups.chat.unpin') : t('groups.chat.pin')}
                          aria-label={msg.isPinned ? t('groups.chat.unpin') : t('groups.chat.pin')}
                        >
                          <FiBookmark size={13} />
                        </button>
                        <button
                          type="button"
                          className="group-icon-btn group-icon-btn--sm group-icon-btn--danger"
                          onClick={() => setPendingDeleteMsg(msg)}
                          title={t('groups.chat.delete')}
                          aria-label={t('groups.chat.delete')}
                        >
                          <FiTrash2 size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Live Typing Indicator */}
      <div className="group-chat__typing" aria-live="polite">
        {typingText && (
          <>
            <span className="group-typing-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span>{typingText}</span>
          </>
        )}
      </div>

      {/* Composer */}
      <form className="group-composer" onSubmit={handleSend}>
        <input
          ref={fileInputRef}
          type="file"
          className="sr-only"
          accept={ACCEPTED_FILE_TYPES}
          onChange={handleFileSelect}
          disabled={isUploading}
        />
        <button
          type="button"
          className="group-icon-btn group-composer__attach"
          onClick={() => fileInputRef.current?.click()}
          disabled={isUploading || isSending}
          title={t('groups.chat.attachHint')}
          aria-label={t('groups.chat.attachFile')}
        >
          <FiPaperclip size={18} />
        </button>

        <div className="group-composer__input-wrap">
          <textarea
            className="group-composer__input"
            value={draft}
            onChange={handleDraftChange}
            onKeyDown={handleComposerKeyDown}
            onBlur={emitTypingStop}
            placeholder={
              isUploading ? t('groups.documents.uploading') : t('groups.chat.composerPlaceholder')
            }
            rows={1}
            maxLength={MAX_MESSAGE_LENGTH}
            disabled={isSending || isUploading}
            aria-label={t('groups.chat.composerPlaceholder')}
          />
          {draft.length >= 1800 && (
            <span className="group-composer__counter">
              {draft.length}/{MAX_MESSAGE_LENGTH}
            </span>
          )}
        </div>

        <button
          type="submit"
          className="btn btn--primary btn--sm group-composer__send"
          disabled={isSending || isUploading || !draft.trim()}
          aria-label={t('groups.chat.send')}
        >
          <FiSend size={15} />
          <span className="group-composer__send-label">
            {isSending ? t('groups.chat.sending') : t('groups.chat.send')}
          </span>
        </button>
      </form>

      {/* Delete Message Confirmation */}
      <Modal
        isOpen={Boolean(pendingDeleteMsg)}
        onClose={() => !isDeletingMsg && setPendingDeleteMsg(null)}
        title={t('groups.chat.delete')}
      >
        <div className="confirm-dialog">
          <p className="confirm-dialog__message">{t('groups.chat.confirmDeleteMessage')}</p>
          <div className="confirm-dialog__actions">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => setPendingDeleteMsg(null)}
              disabled={isDeletingMsg}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={handleConfirmDelete}
              disabled={isDeletingMsg}
            >
              {isDeletingMsg ? t('groups.deleteModal.deleting') : t('common.delete')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default GroupChatTab;
