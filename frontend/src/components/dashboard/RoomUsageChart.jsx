import { useTranslation } from 'react-i18next';
import './RoomUsageChart.css';

const GRADIENT_COLORS = [
  '#0f62fe',
  '#2563eb',
  '#3b82f6',
  '#0284c7',
  '#0d9488',
  '#0891b2',
  '#475569',
  '#64748b',
];

/**
 * RoomUsageChart — custom progress list showing room booking count and total hours.
 * Props:
 *   data    {Array<{ roomId, roomName, bookingCount, totalHours, location }>}
 *   loading {boolean}
 */
const RoomUsageChart = ({ data = [], loading = false }) => {
  const { t } = useTranslation();

  if (loading) {
    return (
      <div className="chart-skeleton">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="chart-skeleton__bar" style={{ width: `${85 - i * 12}%` }} />
        ))}
      </div>
    );
  }

  if (!data.length) {
    return <div className="chart-empty">{t('dashboard.noData')}</div>;
  }

  const displayData = data.slice(0, 10);
  const maxBookings = Math.max(...displayData.map((d) => d.bookingCount), 1);

  return (
    <div className="room-usage-list">
      {displayData.map((item, index) => {
        const percentage = (item.bookingCount / maxBookings) * 100;
        const barColor = GRADIENT_COLORS[index % GRADIENT_COLORS.length];

        return (
          <div key={item.roomId || index} className="room-usage-row">
            <div className="room-usage-row__info">
              <span className="room-usage-row__name" title={item.roomName}>
                {item.roomName}
                {item.location && <span className="room-usage-row__location">· {item.location}</span>}
              </span>
              <span className="room-usage-row__stats">
                <span className="room-usage-row__count">
                  {t('dashboard.countTime', { count: item.bookingCount })}
                </span>
                <span className="room-usage-row__divider">•</span>
                <span className="room-usage-row__hours">
                  {t('dashboard.hoursUnit', { count: item.totalHours })}
                </span>
              </span>
            </div>
            <div className="room-usage-row__bar-container">
              <div 
                className="room-usage-row__bar-fill" 
                style={{ 
                  width: `${percentage}%`,
                  background: barColor
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default RoomUsageChart;
