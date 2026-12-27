import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  FiX,
  FiArrowUp,
  FiRotateCcw,
  FiClock,
  FiUsers,
  FiMapPin,
  FiCheck,
  FiStar,
  FiMaximize2,
  FiMinimize2,
  FiSearch,
  FiCalendar,
  FiHome,
  FiChevronRight,
  FiCheckSquare,
  FiBarChart2,
  FiUser,
  FiMessageCircle,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import chatService from '../../services/chat.service';
import bookingService from '../../services/booking.service';
import './ChatWidget.css';

// --- Geometric Workspace Mark (replaces generic robot emoji) -----------------

const WorkspaceMark = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 20 20"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect x="2.5" y="2.5" width="6.5" height="6.5" rx="1.75" stroke="currentColor" strokeWidth="1.6" />
    <rect x="11" y="2.5" width="6.5" height="6.5" rx="1.75" stroke="currentColor" strokeWidth="1.6" />
    <rect x="2.5" y="11" width="6.5" height="6.5" rx="1.75" stroke="currentColor" strokeWidth="1.6" />
    <circle cx="14.25" cy="14.25" r="3" fill="currentColor" />
  </svg>
);

// --- Tool Activity Labels ----------------------------------------------------

const TOOL_LABELS_VI = {
  search_available_rooms: 'Đã tìm phòng trống',
  check_room_availability: 'Đã kiểm tra lịch phòng',
  get_room_details: 'Đã xem thông tin phòng',
  propose_booking: 'Đã kiểm tra & chuẩn bị lịch',
  list_my_bookings: 'Đã tải lịch họp của bạn',
  cancel_booking: 'Đã hủy lịch họp',
  check_in_booking: 'Đã check-in',
  list_my_templates: 'Đã tải mẫu đặt phòng',
  list_favorite_rooms: 'Đã tải phòng yêu thích',
  list_pending_bookings: 'Đã tải lịch chờ duyệt',
  approve_booking: 'Đã duyệt yêu cầu',
  reject_booking: 'Đã từ chối yêu cầu',
  get_room_analytics: 'Đã tổng hợp thống kê',
};

const TOOL_LABELS_EN = {
  search_available_rooms: 'Searched available rooms',
  check_room_availability: 'Checked room schedule',
  get_room_details: 'Loaded room details',
  propose_booking: 'Validated booking slot',
  list_my_bookings: 'Loaded your schedule',
  cancel_booking: 'Cancelled booking',
  check_in_booking: 'Checked in',
  list_my_templates: 'Loaded templates',
  list_favorite_rooms: 'Loaded favorites',
  list_pending_bookings: 'Loaded pending approvals',
  approve_booking: 'Approved request',
  reject_booking: 'Rejected request',
  get_room_analytics: 'Compiled analytics',
};

// --- Sub-components ----------------------------------------------------------

const ToolActivityLine = ({ toolsUsed }) => {
  const { i18n } = useTranslation();
  if (!Array.isArray(toolsUsed) || toolsUsed.length === 0) return null;
  const labels = i18n.language === 'en' ? TOOL_LABELS_EN : TOOL_LABELS_VI;
  const summary = toolsUsed.map((tool) => labels[tool] || tool).join(' · ');

  return (
    <div className="chat-tool-trace">
      <FiCheck size={11} />
      <span>{summary}</span>
    </div>
  );
};

const RoomCard = ({ room, onBook, requestedSlot }) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'en' ? 'en-US' : 'vi-VN';

  return (
    <div className="chat-room-card">
      <div className="chat-room-card__top">
        <div className="chat-room-card__title-group">
          <span className="chat-room-card__name">{room.name}</span>
          {room.isFavorite && <FiStar size={12} className="chat-room-card__fav" />}
          {room.autoApprove && (
            <span className="chat-room-card__auto">
              <span className="chat-status-dot chat-status-dot--success" />
              {t('chat.autoApproveBadge')}
            </span>
          )}
        </div>
        <button className="chat-room-card__btn" onClick={() => onBook(room, requestedSlot)}>
          {t('chat.bookThisRoom')}
        </button>
      </div>

      <div className="chat-room-card__meta">
        <span>
          <FiUsers size={11} /> {room.capacity} {t('rooms.capacityUnit')}
        </span>
        <span className="chat-meta-sep">·</span>
        <span>
          <FiMapPin size={11} /> {room.location}
        </span>
        {requestedSlot && (
          <>
            <span className="chat-meta-sep">·</span>
            <span className="chat-room-card__slot-inline">
              <FiClock size={11} />
              {requestedSlot.startTime}–{requestedSlot.endTime}
              {requestedSlot.date &&
                `, ${new Date(`${requestedSlot.date}T00:00:00`).toLocaleDateString(locale, {
                  day: '2-digit',
                  month: '2-digit',
                })}`}
            </span>
          </>
        )}
      </div>

      {room.equipment && room.equipment.length > 0 && (
        <div className="chat-room-card__equipment">
          {room.equipment.slice(0, 4).map((eq) => (
            <span key={eq} className="chat-room-card__tag">
              {eq}
            </span>
          ))}
          {room.equipment.length > 4 && (
            <span className="chat-room-card__tag">+{room.equipment.length - 4}</span>
          )}
        </div>
      )}
    </div>
  );
};

const BookingProposalCard = ({ proposal, onConfirm, onDecline, confirming }) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'en' ? 'en-US' : 'vi-VN';
  const [title, setTitle] = useState(proposal.title || '');

  const dateLabel = new Date(proposal.startTime).toLocaleDateString(locale, {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timeRange = `${new Date(proposal.startTime).toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
  })} – ${new Date(proposal.endTime).toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
  })}`;

  return (
    <div className="chat-proposal-card">
      <div className="chat-proposal-card__header">
        <span className="chat-proposal-card__title">{t('chat.confirmBookingTitle')}</span>
        {proposal.autoApprove && (
          <span className="chat-room-card__auto">
            <span className="chat-status-dot chat-status-dot--success" />
            {t('chat.autoApproveBadge')}
          </span>
        )}
      </div>

      <div className="chat-proposal-card__rows">
        <div className="chat-proposal-card__row">
          <FiHome size={13} className="chat-proposal-card__icon" />
          <strong>{proposal.roomName || proposal.room?.name}</strong>
          {proposal.location && (
            <span className="chat-proposal-card__sub">· {proposal.location}</span>
          )}
        </div>
        <div className="chat-proposal-card__row">
          <FiCalendar size={13} className="chat-proposal-card__icon" />
          <span>{dateLabel}</span>
        </div>
        <div className="chat-proposal-card__row">
          <FiClock size={13} className="chat-proposal-card__icon" />
          <span>{timeRange}</span>
        </div>
      </div>

      <div className="chat-proposal-card__field">
        <label className="chat-proposal-card__label">{t('chat.meetingTitleLabel')}</label>
        <input
          type="text"
          className="chat-proposal-card__input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          disabled={confirming}
          maxLength={200}
        />
      </div>

      <div className="chat-proposal-card__actions">
        <button
          className="chat-proposal-card__btn-decline"
          onClick={() => onDecline(proposal)}
          disabled={confirming}
        >
          {t('common.cancel')}
        </button>
        <button
          className="chat-proposal-card__btn-confirm"
          onClick={() => onConfirm({ ...proposal, title: title.trim() || proposal.title })}
          disabled={confirming}
        >
          {confirming ? t('chat.bookingInProgress') : t('chat.confirmBookBtn')}
        </button>
      </div>
    </div>
  );
};

const BookingItem = ({ booking, onCancel, onCheckIn, busyId }) => {
  const { t, i18n } = useTranslation();
  const statusLabel = {
    pending: t('chat.status.pending'),
    approved: t('chat.status.approved'),
    rejected: t('chat.status.rejected'),
    cancelled: t('chat.status.cancelled'),
  };

  const locale = i18n.language === 'en' ? 'en-US' : 'vi-VN';
  const fmtDateTime = (iso) =>
    new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });

  const now = Date.now();
  const startMs = new Date(booking.startTime).getTime();
  const canCheckIn =
    booking.status === 'approved' &&
    !booking.checkedIn &&
    now >= startMs - 10 * 60 * 1000 &&
    now <= startMs + 30 * 60 * 1000;
  const canCancel =
    ['pending', 'approved'].includes(booking.status) && new Date(booking.endTime).getTime() > now;
  const isBusy = busyId === booking.id;

  return (
    <div className="chat-booking-item">
      <div className="chat-booking-item__top">
        <span className="chat-booking-item__title">{booking.title}</span>
        <span className={`chat-status-pill chat-status-pill--${booking.status}`}>
          {statusLabel[booking.status] || booking.status}
        </span>
      </div>
      <div className="chat-booking-item__meta">
        <span>
          <FiMapPin size={11} /> {booking.room?.name}
        </span>
        <span className="chat-meta-sep">·</span>
        <span>
          <FiClock size={11} /> {fmtDateTime(booking.startTime)}
        </span>
        {booking.checkedIn && <span className="chat-checkedin-tag">Checked-in</span>}
      </div>
      {(canCheckIn || canCancel) && (
        <div className="chat-booking-item__actions">
          {canCheckIn && (
            <button
              className="chat-mini-btn chat-mini-btn--primary"
              onClick={() => onCheckIn(booking)}
              disabled={isBusy}
            >
              <FiCheck size={11} /> Check-in
            </button>
          )}
          {canCancel && (
            <button
              className="chat-mini-btn chat-mini-btn--danger"
              onClick={() => onCancel(booking)}
              disabled={isBusy}
            >
              {t('common.cancel')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

const PendingApprovalCard = ({ booking, onApprove, onReject, busyId }) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'en' ? 'en-US' : 'vi-VN';
  const fmt = (iso) =>
    new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
  const isBusy = busyId === booking.id;

  return (
    <div className="chat-booking-item chat-booking-item--pending">
      <div className="chat-booking-item__top">
        <span className="chat-booking-item__title">{booking.title}</span>
        <span className="chat-status-pill chat-status-pill--pending">
          {t('chat.status.pending')}
        </span>
      </div>
      <div className="chat-booking-item__meta">
        <span>
          <FiMapPin size={11} /> {booking.room?.name}
        </span>
        <span className="chat-meta-sep">·</span>
        <span>
          <FiUser size={11} /> {booking.user?.fullName}
        </span>
      </div>
      <div className="chat-booking-item__meta">
        <span>
          <FiClock size={11} /> {fmt(booking.startTime)} –{' '}
          {new Date(booking.endTime).toLocaleTimeString(locale, {
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      </div>
      <div className="chat-booking-item__actions">
        <button
          className="chat-mini-btn chat-mini-btn--danger"
          onClick={() => onReject(booking)}
          disabled={isBusy}
        >
          {t('chat.rejectBtn')}
        </button>
        <button
          className="chat-mini-btn chat-mini-btn--primary"
          onClick={() => onApprove(booking)}
          disabled={isBusy}
        >
          {t('chat.approveBtn')}
        </button>
      </div>
    </div>
  );
};

const NoRoomsCard = ({ requestedSlot, suggestions, onSelectSlot }) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'en' ? 'en-US' : 'vi-VN';

  const fmt = (slot) => {
    const dateStr = slot.date
      ? new Date(`${slot.date}T00:00:00`).toLocaleDateString(locale, {
          day: '2-digit',
          month: '2-digit',
        })
      : '';
    return `${slot.startTime}–${slot.endTime}${dateStr ? `, ${dateStr}` : ''}`;
  };

  return (
    <div className="chat-no-rooms-card">
      <div className="chat-no-rooms-card__msg">
        <FiSearch size={13} />
        <span>
          {t('chat.noRoomsFoundAt')} <strong>{requestedSlot?.startTime}</strong>
          {requestedSlot?.date && (
            <>
              {' '}
              (
              {new Date(`${requestedSlot.date}T00:00:00`).toLocaleDateString(locale, {
                day: '2-digit',
                month: '2-digit',
              })}
              )
            </>
          )}
        </span>
      </div>
      {suggestions && suggestions.length > 0 && (
        <>
          <div className="chat-no-rooms-card__hint">{t('chat.alternativeSlotsHint')}</div>
          <div className="chat-no-rooms-card__suggestions">
            {suggestions.map((s, i) => (
              <button key={i} className="chat-slot-chip" onClick={() => onSelectSlot(s)}>
                <FiClock size={12} />
                <span>{fmt(s)}</span>
                <span className="chat-slot-chip__count">
                  {s.roomCount} {t('chat.roomsUnit')}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
};

const ThinkingIndicator = () => {
  const { t } = useTranslation();
  return (
    <div className="chat-turn chat-turn--assistant">
      <div className="chat-thinking">
        <span className="chat-thinking__spinner" />
        <span>{t('chat.thinking')}</span>
      </div>
    </div>
  );
};

const RoomsSection = ({ rooms, requestedSlot, onBook }) => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const LIMIT = 3;
  const visible = expanded ? rooms : rooms.slice(0, LIMIT);
  const extra = rooms.length - LIMIT;

  return (
    <div className="chat-cards">
      {visible.map((room) => (
        <RoomCard key={room.id} room={room} onBook={onBook} requestedSlot={requestedSlot} />
      ))}
      {!expanded && extra > 0 && (
        <button className="chat-show-more-btn" onClick={() => setExpanded(true)}>
          {t('chat.showMoreRooms', { count: extra })}
        </button>
      )}
      {expanded && rooms.length > LIMIT && (
        <button className="chat-show-more-btn" onClick={() => setExpanded(false)}>
          {t('chat.collapseRooms')}
        </button>
      )}
    </div>
  );
};

// --- Main ChatWidget ---------------------------------------------------------

const ChatWidget = () => {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [pendingProposal, setPendingProposal] = useState(null);
  const [confirmingProposal, setConfirmingProposal] = useState(false);
  const [busyBookingId, setBusyBookingId] = useState(null);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  const isPrivileged = user?.role === 'admin' || user?.role === 'approver';
  const firstName = user?.fullName?.trim().split(/\s+/).slice(-1)[0] || '';

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, isLoading, scrollToBottom]);

  useEffect(() => {
    if (isOpen && !historyLoaded && user) {
      loadHistory();
    }
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 200);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, user]);

  // Auto-resize composer textarea
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [input]);

  const loadHistory = async () => {
    try {
      const res = await chatService.getHistory(50);
      const history = res.data || [];
      if (history.length > 0) {
        setMessages(history);
      }
      setHistoryLoaded(true);
    } catch {
      setHistoryLoaded(true);
    }
  };

  const handleSend = async (messageText) => {
    const text = (messageText || input).trim();
    if (!text || isLoading) return;

    setInput('');
    setPendingProposal(null);

    const userMsg = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: text,
      metadata: null,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setIsLoading(true);

    try {
      const res = await chatService.sendMessage(text);
      const aiData = res.data;

      if (aiData.action === 'propose_booking' && aiData.proposal) {
        setPendingProposal(aiData.proposal);
      }

      const aiMsg = {
        id: `ai-${Date.now()}`,
        role: 'assistant',
        content: aiData.reply,
        metadata: {
          action: aiData.action,
          rooms: aiData.rooms,
          requestedSlot: aiData.requestedSlot,
          suggestions: aiData.suggestions,
          proposal: aiData.proposal,
          bookings: aiData.bookings,
          pendingBookings: aiData.pendingBookings,
          templates: aiData.templates,
          booking: aiData.booking,
          toolsUsed: aiData.toolsUsed,
        },
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, aiMsg]);
    } catch (err) {
      const errMsg = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content:
          err.response?.data?.error?.message ||
          err.response?.data?.message ||
          t('chat.errorOccurred'),
        metadata: null,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, errMsg]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleBookRoom = (room, slot) => {
    let bookPrompt;
    if (slot?.date && slot?.startTime) {
      const endPart = slot.endTime ? ` đến ${slot.endTime}` : '';
      const endPartEn = slot.endTime ? ` to ${slot.endTime}` : '';
      bookPrompt =
        i18n.language === 'en'
          ? `Book room ${room.name} on ${slot.date} from ${slot.startTime}${endPartEn}`
          : `Đặt phòng ${room.name} ngày ${slot.date} từ ${slot.startTime}${endPart}`;
    } else {
      bookPrompt =
        i18n.language === 'en' ? `Book room ${room.name}` : `Đặt phòng ${room.name}`;
    }
    handleSend(bookPrompt);
  };

  const handleSelectAltSlot = (slot) => {
    const prompt =
      i18n.language === 'en'
        ? `Find available rooms on ${slot.date} from ${slot.startTime} to ${slot.endTime}`
        : `Tìm phòng trống ngày ${slot.date} từ ${slot.startTime} đến ${slot.endTime}`;
    handleSend(prompt);
  };

  const handleConfirmProposal = async (proposalArg) => {
    const proposal = proposalArg || pendingProposal;
    if (!proposal || confirmingProposal) return;
    setConfirmingProposal(true);
    try {
      await bookingService.createBooking({
        roomId: proposal.roomId,
        title: proposal.title,
        startTime: proposal.startTime,
        endTime: proposal.endTime,
      });
      setPendingProposal(null);
      const successMsg = {
        id: `success-${Date.now()}`,
        role: 'assistant',
        content: t('chat.bookingSuccessMsg', {
          title: proposal.title,
          room: proposal.roomName || proposal.room?.name,
        }),
        metadata: null,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) =>
        prev
          .map((m) => {
            if (
              m?.metadata?.proposal &&
              m.metadata.proposal.roomId === proposal.roomId &&
              m.metadata.proposal.startTime === proposal.startTime
            ) {
              return { ...m, metadata: { ...m.metadata, proposal: null } };
            }
            return m;
          })
          .concat([successMsg])
      );
      toast.success(t('chat.bookingSuccessToast'));
    } catch (err) {
      toast.error(
        err.response?.data?.error?.message ||
          err.response?.data?.message ||
          t('chat.bookingFailedToast')
      );
    } finally {
      setConfirmingProposal(false);
    }
  };

  const handleDeclineProposal = (proposalArg) => {
    const proposal = proposalArg || pendingProposal;
    setPendingProposal(null);
    const declineMsg = {
      id: `decline-${Date.now()}`,
      role: 'assistant',
      content: t('chat.proposalCancelled'),
      metadata: null,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) =>
      prev
        .map((m) => {
          if (
            proposal &&
            m?.metadata?.proposal &&
            m.metadata.proposal.roomId === proposal.roomId &&
            m.metadata.proposal.startTime === proposal.startTime
          ) {
            return { ...m, metadata: { ...m.metadata, proposal: null } };
          }
          return m;
        })
        .concat([declineMsg])
    );
  };

  const handleQuickCancelBooking = async (booking) => {
    if (!window.confirm(t('chat.confirmCancelBooking', { title: booking.title }))) return;
    setBusyBookingId(booking.id);
    try {
      await bookingService.cancelBooking(booking.id);
      toast.success(t('chat.cancelSuccessToast'));
      setMessages((prev) =>
        prev.map((m) =>
          m?.metadata?.bookings
            ? {
                ...m,
                metadata: {
                  ...m.metadata,
                  bookings: m.metadata.bookings.map((b) =>
                    b.id === booking.id ? { ...b, status: 'cancelled' } : b
                  ),
                },
              }
            : m
        )
      );
    } catch (err) {
      toast.error(err.response?.data?.message || t('chat.actionFailedToast'));
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleQuickCheckIn = async (booking) => {
    setBusyBookingId(booking.id);
    try {
      await bookingService.checkInBooking(booking.id);
      toast.success(t('chat.checkInSuccessToast'));
      setMessages((prev) =>
        prev.map((m) =>
          m?.metadata?.bookings
            ? {
                ...m,
                metadata: {
                  ...m.metadata,
                  bookings: m.metadata.bookings.map((b) =>
                    b.id === booking.id ? { ...b, checkedIn: true } : b
                  ),
                },
              }
            : m
        )
      );
    } catch (err) {
      toast.error(err.response?.data?.message || t('chat.actionFailedToast'));
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleQuickApprove = async (booking) => {
    setBusyBookingId(booking.id);
    try {
      await bookingService.approveBooking(booking.id);
      toast.success(t('chat.approveSuccessToast'));
      setMessages((prev) =>
        prev.map((m) =>
          m?.metadata?.pendingBookings
            ? {
                ...m,
                metadata: {
                  ...m.metadata,
                  pendingBookings: m.metadata.pendingBookings.filter((b) => b.id !== booking.id),
                },
              }
            : m
        )
      );
    } catch (err) {
      toast.error(err.response?.data?.message || t('chat.actionFailedToast'));
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleQuickReject = async (booking) => {
    const reason = window.prompt(t('chat.rejectReasonPrompt'));
    if (reason === null) return;
    setBusyBookingId(booking.id);
    try {
      await bookingService.rejectBooking(booking.id, reason.trim() || 'Không phù hợp lịch trình');
      toast.success(t('chat.rejectSuccessToast'));
      setMessages((prev) =>
        prev.map((m) =>
          m?.metadata?.pendingBookings
            ? {
                ...m,
                metadata: {
                  ...m.metadata,
                  pendingBookings: m.metadata.pendingBookings.filter((b) => b.id !== booking.id),
                },
              }
            : m
        )
      );
    } catch (err) {
      toast.error(err.response?.data?.message || t('chat.actionFailedToast'));
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleClearHistory = async () => {
    if (!window.confirm(t('chat.clearHistoryConfirm'))) return;
    try {
      await chatService.clearHistory();
      setMessages([]);
      setPendingProposal(null);
      setHistoryLoaded(true);
      toast.success(t('chat.clearHistorySuccess'));
    } catch {
      toast.error(t('chat.clearHistoryFailed'));
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  /**
   * Safe inline Markdown renderer supporting **bold**, `code`, and safe [label](url).
   */
  const renderInlineMarkdown = (line) => {
    const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
    const parts = line.split(tokenRegex);
    return parts.map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={i}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return (
          <code key={i} className="chat-inline-code">
            {part.slice(1, -1)}
          </code>
        );
      }
      const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        const [, label, rawHref] = linkMatch;
        const href = rawHref.trim();
        if (href.startsWith('/') && !href.startsWith('//')) {
          return (
            <button
              key={i}
              type="button"
              className="chat-inline-link"
              onClick={() => {
                setIsOpen(false);
                navigate(href);
              }}
            >
              {label}
            </button>
          );
        }
        if (/^https?:\/\//i.test(href)) {
          return (
            <a
              key={i}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="chat-inline-link"
            >
              {label}
            </a>
          );
        }
        return label;
      }
      return part;
    });
  };

  const renderMessage = (msg) => {
    const isUser = msg.role === 'user';
    const meta = msg.metadata;
    const locale = i18n.language === 'en' ? 'en-US' : 'vi-VN';
    const hasRooms = Array.isArray(meta?.rooms) && meta.rooms.length > 0;
    const hasNoRooms =
      meta?.action === 'query_rooms' && Array.isArray(meta?.rooms) && meta.rooms.length === 0;
    const timeLabel = new Date(msg.createdAt).toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
    });

    if (isUser) {
      return (
        <div key={msg.id} className="chat-turn chat-turn--user">
          <div className="chat-user-msg">
            {msg.content.split('\n').map((line, i, arr) => (
              <span key={i}>
                {line}
                {i < arr.length - 1 && <br />}
              </span>
            ))}
          </div>
          <span className="chat-time">{timeLabel}</span>
        </div>
      );
    }

    return (
      <div key={msg.id} className="chat-turn chat-turn--assistant">
        {msg.content && (
          <div className="chat-assistant-text">
            {msg.content.split('\n').map((line, i, arr) => (
              <span key={i}>
                {renderInlineMarkdown(line)}
                {i < arr.length - 1 && <br />}
              </span>
            ))}
          </div>
        )}

        {hasRooms && (
          <RoomsSection
            rooms={meta.rooms}
            requestedSlot={meta.requestedSlot}
            onBook={handleBookRoom}
          />
        )}

        {hasNoRooms && (
          <NoRoomsCard
            requestedSlot={meta.requestedSlot}
            suggestions={meta.suggestions}
            onSelectSlot={handleSelectAltSlot}
          />
        )}

        {meta?.proposal && (
          <BookingProposalCard
            proposal={meta.proposal}
            onConfirm={handleConfirmProposal}
            onDecline={handleDeclineProposal}
            confirming={confirmingProposal}
          />
        )}

        {Array.isArray(meta?.bookings) && meta.bookings.length > 0 && (
          <div className="chat-booking-list">
            {meta.bookings.map((b) => (
              <BookingItem
                key={b.id}
                booking={b}
                onCancel={handleQuickCancelBooking}
                onCheckIn={handleQuickCheckIn}
                busyId={busyBookingId}
              />
            ))}
          </div>
        )}

        {Array.isArray(meta?.pendingBookings) && meta.pendingBookings.length > 0 && (
          <div className="chat-booking-list">
            {meta.pendingBookings.map((b) => (
              <PendingApprovalCard
                key={b.id}
                booking={b}
                onApprove={handleQuickApprove}
                onReject={handleQuickReject}
                busyId={busyBookingId}
              />
            ))}
          </div>
        )}

        {meta?.booking && (
          <div className="chat-booking-result">
            <FiCheck size={13} />
            <span>#{meta.booking.id?.slice(0, 8)}</span>
          </div>
        )}

        <div className="chat-assistant-footer">
          <ToolActivityLine toolsUsed={meta?.toolsUsed} />
          <span className="chat-time">{timeLabel}</span>
        </div>
      </div>
    );
  };

  if (!user) return null;

  const starterItems = [
    { icon: FiSearch, text: t('chat.prompts.roomAvailableToday') },
    { icon: FiCalendar, text: t('chat.prompts.bookRoomTomorrow') },
    { icon: FiClock, text: t('chat.prompts.myBookingsToday') },
    ...(isPrivileged
      ? [
          { icon: FiCheckSquare, text: t('chat.prompts.pendingApprovals') },
          { icon: FiBarChart2, text: t('chat.prompts.weeklyStats') },
        ]
      : []),
  ];

  return (
    <>
      {/* Launcher Button */}
      <button
        id="ai-chat-bubble-btn"
        className={`chat-launcher ${isOpen ? 'chat-launcher--open' : ''}`}
        onClick={() => setIsOpen((v) => !v)}
        aria-label={t('chat.headerTitle')}
        title={t('chat.headerTitle')}
      >
        {isOpen ? (
          <FiX size={18} />
        ) : (
          <>
            <FiMessageCircle size={17} />
            <span className="chat-launcher__label">{t('chat.launcherLabel')}</span>
          </>
        )}
      </button>

      {/* Assistant Panel */}
      {isOpen && (
        <div
          className={`chat-panel ${isExpanded ? 'chat-panel--expanded' : ''}`}
          role="dialog"
          aria-label={t('chat.headerTitle')}
        >
          {/* Minimal Header */}
          <div className="chat-panel__header">
            <div className="chat-panel__header-info">
              <div className="chat-panel__mark">
                <WorkspaceMark size={15} />
              </div>
              <div className="chat-panel__heading">
                <span className="chat-panel__title">{t('chat.headerTitle')}</span>
                <span className="chat-panel__subtitle">{t('chat.subtitle')}</span>
              </div>
            </div>
            <div className="chat-panel__header-actions">
              {messages.length > 0 && (
                <button
                  className="chat-icon-btn"
                  onClick={handleClearHistory}
                  title={t('chat.clearHistoryTooltip')}
                  id="chat-clear-history-btn"
                >
                  <FiRotateCcw size={14} />
                </button>
              )}
              <button
                className="chat-icon-btn"
                onClick={() => setIsExpanded((v) => !v)}
                title={isExpanded ? t('chat.collapsePanel') : t('chat.expandPanel')}
                id="chat-expand-btn"
              >
                {isExpanded ? <FiMinimize2 size={14} /> : <FiMaximize2 size={14} />}
              </button>
              <button
                className="chat-icon-btn"
                onClick={() => setIsOpen(false)}
                title={t('floorMap.close')}
                id="chat-close-btn"
              >
                <FiX size={16} />
              </button>
            </div>
          </div>

          {/* Conversation Canvas */}
          <div className="chat-panel__messages" id="chat-messages-container">
            {messages.length === 0 && !isLoading ? (
              <div className="chat-empty">
                <div className="chat-empty__mark">
                  <WorkspaceMark size={20} />
                </div>
                <h4 className="chat-empty__title">
                  {t('chat.emptyTitle', { name: firstName || 'bạn' })}
                </h4>
                <p className="chat-empty__subtitle">{t('chat.emptySubtitle')}</p>

                <div className="chat-starter-list">
                  {starterItems.map(({ icon: Icon, text }) => (
                    <button
                      key={text}
                      className="chat-starter-item"
                      onClick={() => handleSend(text)}
                    >
                      <Icon size={14} className="chat-starter-item__icon" />
                      <span className="chat-starter-item__text">{text}</span>
                      <FiChevronRight size={13} className="chat-starter-item__arrow" />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {messages.map(renderMessage)}
                {isLoading && <ThinkingIndicator />}
              </>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Composer */}
          <div className="chat-composer-wrap">
            <div className="chat-composer">
              <textarea
                ref={inputRef}
                id="chat-input"
                className="chat-input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('chat.inputPlaceholder')}
                rows={1}
                disabled={isLoading}
              />
              <button
                id="chat-send-btn"
                className="chat-send-btn"
                onClick={() => handleSend()}
                disabled={!input.trim() || isLoading}
                aria-label={t('comments.send')}
              >
                <FiArrowUp size={16} />
              </button>
            </div>
            <div className="chat-composer__hint">{t('chat.inputHint')}</div>
          </div>
        </div>
      )}
    </>
  );
};

export default ChatWidget;
