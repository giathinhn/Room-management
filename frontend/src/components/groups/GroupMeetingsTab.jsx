import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FiCalendar, FiClock, FiMapPin, FiUser, FiChevronRight, FiPlus } from 'react-icons/fi';
import { translateRoom } from '../../utils/roomTranslate';

const formatBookingTime = (startTime, endTime, locale) => {
  if (!startTime) return '';
  const start = new Date(startTime);
  const end = endTime ? new Date(endTime) : null;
  if (Number.isNaN(start.getTime())) return '';

  const dateFmt = new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timeFmt = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const timeRange =
    end && !Number.isNaN(end.getTime())
      ? `${timeFmt.format(start)}–${timeFmt.format(end)}`
      : timeFmt.format(start);

  return `${dateFmt.format(start)} · ${timeRange}`;
};

/**
 * GroupMeetingsTab — lists upcoming and past bookings linked to the group
 * with status pills, room/time/creator metadata, and quick booking CTA.
 */
function GroupMeetingsTab({ groupId, bookings, isLoading }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const locale = i18n.language?.startsWith('en') ? 'en-US' : 'vi-VN';

  const { upcoming, past } = useMemo(() => {
    const now = Date.now();
    const upcomingList = [];
    const pastList = [];

    for (const booking of bookings) {
      const endMs = new Date(booking.endTime || booking.startTime).getTime();
      if (
        !Number.isNaN(endMs) &&
        endMs >= now &&
        booking.status !== 'cancelled' &&
        booking.status !== 'rejected'
      ) {
        upcomingList.push(booking);
      } else {
        pastList.push(booking);
      }
    }

    upcomingList.sort(
      (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
    );
    pastList.sort(
      (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
    );

    return { upcoming: upcomingList, past: pastList };
  }, [bookings]);

  const renderBookingCard = (booking) => {
    const translatedRoom = booking.room ? translateRoom(booking.room, t) : null;
    return (
      <Link key={booking.id} to={`/bookings/${booking.id}`} className="group-meeting-card">
        <div className="group-meeting-card__main">
          <div className="group-meeting-card__title-row">
            <h4 className="group-meeting-card__title">{booking.title}</h4>
            <span className={`badge badge-${booking.status}`}>
              {t(`bookings.status.${booking.status}`)}
            </span>
          </div>

          <div className="group-meeting-card__meta">
            {translatedRoom && (
              <span className="group-meeting-card__meta-item">
                <FiMapPin size={13} />
                <span>{translatedRoom.name}</span>
              </span>
            )}
            <span className="group-meeting-card__meta-item">
              <FiClock size={13} />
              <span>{formatBookingTime(booking.startTime, booking.endTime, locale)}</span>
            </span>
            {booking.user?.fullName && (
              <span className="group-meeting-card__meta-item">
                <FiUser size={13} />
                <span>{booking.user.fullName}</span>
              </span>
            )}
          </div>
        </div>

        <span className="group-meeting-card__action">
          <span className="group-meeting-card__action-label">
            {t('groups.meetings.viewDetails')}
          </span>
          <FiChevronRight size={16} />
        </span>
      </Link>
    );
  };

  return (
    <div className="group-tab-pane">
      <div className="group-section-toolbar">
        <h3 className="group-section-title">
          {t('groups.meetings.title')} ({bookings.length})
        </h3>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          onClick={() => navigate(`/bookings/new?groupId=${groupId}`)}
        >
          <FiPlus size={14} />
          <span>{t('groups.meetings.bookForGroup')}</span>
        </button>
      </div>

      {isLoading ? (
        <div className="group-pane-state">
          <span>{t('groups.meetings.loading')}</span>
        </div>
      ) : bookings.length === 0 ? (
        <div className="group-pane-state">
          <div className="group-pane-state__icon">
            <FiCalendar size={28} />
          </div>
          <h4 className="group-pane-state__title">{t('groups.meetings.emptyTitle')}</h4>
          <p className="group-pane-state__desc">{t('groups.meetings.emptyDesc')}</p>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => navigate(`/bookings/new?groupId=${groupId}`)}
          >
            <FiPlus size={14} />
            <span>{t('groups.meetings.bookForGroup')}</span>
          </button>
        </div>
      ) : (
        <div className="group-meetings-sections">
          {upcoming.length > 0 && (
            <div className="group-meetings-group">
              <div className="group-meetings-list">{upcoming.map(renderBookingCard)}</div>
            </div>
          )}

          {past.length > 0 && (
            <div className="group-meetings-group">
              {upcoming.length > 0 && <div className="group-meetings-divider" />}
              <div className="group-meetings-list group-meetings-list--past">
                {past.map(renderBookingCard)}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default GroupMeetingsTab;
