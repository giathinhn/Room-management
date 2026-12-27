import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FiGrid,
  FiCalendar,
  FiShield,
  FiBell,
  FiBarChart2,
  FiClock,
  FiArrowRight,
  FiCheckCircle,
  FiAlertCircle,
  FiUsers,
  FiLayers,
} from 'react-icons/fi';
import api from '../services/api';
import { useTranslation } from 'react-i18next';
import './HomePage.css';

const BrandMark = ({ size = 26 }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <rect width="28" height="28" rx="7" fill="var(--color-primary)" />
    <rect x="6.5" y="7" width="6" height="6" rx="1.5" fill="#fff" />
    <rect x="15.5" y="7" width="6" height="6" rx="1.5" fill="#fff" fillOpacity="0.65" />
    <rect x="6.5" y="15.5" width="6" height="6" rx="1.5" fill="#fff" fillOpacity="0.65" />
    <rect x="15.5" y="15.5" width="6" height="6" rx="1.5" fill="#fff" />
  </svg>
);

function FeatureCard({ icon: Icon, title, description }) {
  return (
    <div className="feature-card">
      <div className="feature-icon">
        <Icon size={18} />
      </div>
      <h3 className="feature-title">{title}</h3>
      <p className="feature-description">{description}</p>
    </div>
  );
}

function HomePage() {
  const { t } = useTranslation();
  const [healthStatus, setHealthStatus] = useState(null);
  const [healthLoading, setHealthLoading] = useState(true);

  useEffect(() => {
    const checkHealth = async () => {
      try {
        const { data } = await api.get('/health');
        setHealthStatus({ ok: true, ...data });
      } catch {
        setHealthStatus({ ok: false });
      } finally {
        setHealthLoading(false);
      }
    };
    checkHealth();
  }, []);

  const features = [
    {
      icon: FiGrid,
      title: t('home.features.rooms.title'),
      description: t('home.features.rooms.desc'),
    },
    {
      icon: FiCalendar,
      title: t('home.features.bookings.title'),
      description: t('home.features.bookings.desc'),
    },
    {
      icon: FiShield,
      title: t('home.features.roles.title'),
      description: t('home.features.roles.desc'),
    },
    {
      icon: FiBell,
      title: t('home.features.notifications.title'),
      description: t('home.features.notifications.desc'),
    },
    {
      icon: FiBarChart2,
      title: t('home.features.dashboard.title'),
      description: t('home.features.dashboard.desc'),
    },
    {
      icon: FiClock,
      title: t('home.features.calendar.title'),
      description: t('home.features.calendar.desc'),
    },
  ];

  const stats = [
    { icon: FiGrid, value: '10', label: t('home.stats.rooms') },
    { icon: FiUsers, value: '4', label: t('home.stats.accounts') },
    { icon: FiCalendar, value: '24/7', label: t('home.stats.bookings') },
    { icon: FiLayers, value: '2', label: 'Tòa nhà / Khu vực' },
  ];

  const previewRows = [
    { room: 'Phòng họp Emerald', floor: 'Tầng 2 · Tòa A', time: '09:00 – 10:30', status: 'approved', label: 'Approved' },
    { room: 'Phòng họp Sapphire', floor: 'Tầng 3 · Tòa A', time: '14:00 – 15:30', status: 'pending', label: 'Pending' },
    { room: 'Phòng họp Ruby', floor: 'Tầng 2 · Tòa B', time: '15:00 – 16:00', status: 'approved', label: 'Approved' },
    { room: 'Hội trường Diamond', floor: 'Tầng 1 · Tòa A', time: '16:30 – 18:00', status: 'approved', label: 'Approved' },
  ];

  const demoAccounts = [
    { email: 'admin@company.com', role: t('roles.admin'), badgeClass: 'badge-rejected', desc: 'Quản trị hệ thống & phòng họp' },
    { email: 'approver@company.com', role: t('roles.approver'), badgeClass: 'badge-pending', desc: 'Phê duyệt yêu cầu đặt phòng' },
    { email: 'user1@company.com', role: t('roles.user'), badgeClass: 'badge-approved', desc: 'Nguyễn Văn A' },
    { email: 'user2@company.com', role: t('roles.user'), badgeClass: 'badge-approved', desc: 'Trần Thị B' },
  ];

  return (
    <div className="home-page">
      {/* Top Navigation */}
      <nav className="home-nav">
        <div className="container nav-inner">
          <Link to="/" className="nav-brand">
            <BrandMark size={26} />
            <span className="brand-name">RoomSync</span>
          </Link>
          <div className="nav-actions">
            <div className="health-indicator" id="health-status-indicator">
              <span
                className={`health-dot ${
                  healthLoading ? 'loading' : healthStatus?.ok ? 'online' : 'offline'
                }`}
              />
              <span className="health-label">
                {healthLoading ? 'Checking...' : healthStatus?.ok ? 'System Online' : 'System Offline'}
              </span>
            </div>
            <Link to="/login" className="btn btn-primary btn--sm" id="btn-get-started">
              {t('home.start')}
            </Link>
          </div>
        </div>
      </nav>

      {/* Hero Section */}
      <section className="hero-section">
        <div className="container hero-grid">
          <div className="hero-content">
            <div className="hero-eyebrow">{t('home.systemName')}</div>
            <h1 className="hero-title">
              {t('home.smartManagement')}{' '}
              <span className="hero-title__accent">{t('home.gradientText')}</span>{' '}
              {t('home.moreEfficient')}
            </h1>
            <p className="hero-description">{t('home.subtitle')}</p>
            <div className="hero-actions">
              <Link to="/login" className="btn btn-primary btn--lg" id="btn-hero-login">
                {t('home.loginButton')}
                <FiArrowRight size={15} />
              </Link>
              <Link to="/rooms" className="btn btn-secondary btn--lg" id="btn-hero-rooms">
                {t('home.viewRooms')}
              </Link>
            </div>
          </div>

          {/* Clean Schedule Board Preview */}
          <div className="hero-preview">
            <div className="preview-board">
              <div className="preview-board__header">
                <span className="preview-board__title">Lịch phòng hôm nay</span>
                <span className="preview-board__meta">Cập nhật trực tiếp</span>
              </div>
              <div className="preview-board__list">
                {previewRows.map((row) => (
                  <div key={row.room} className="preview-row">
                    <div className="preview-row__main">
                      <div className="preview-row__room">{row.room}</div>
                      <div className="preview-row__sub">
                        {row.floor} · {row.time}
                      </div>
                    </div>
                    <span className={`badge badge-${row.status}`}>{row.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Metrics Strip */}
      <section className="stats-section">
        <div className="container">
          <div className="stats-strip">
            {stats.map(({ icon: Icon, value, label }) => (
              <div key={label} className="stat-cell">
                <div className="stat-cell__top">
                  <Icon size={15} className="stat-cell__icon" />
                  <span className="stat-cell__label">{label}</span>
                </div>
                <div className="stat-cell__value">{value}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features Section */}
      <section className="features-section">
        <div className="container">
          <div className="section-header">
            <h2 className="section-title">
              {t('home.featuresTitle')} {t('home.featuresTitleGradient')}
            </h2>
            <p className="section-description">{t('home.featuresSubtitle')}</p>
          </div>
          <div className="features-grid">
            {features.map((feature) => (
              <FeatureCard key={feature.title} {...feature} />
            ))}
          </div>
        </div>
      </section>

      {/* Demo Accounts Section */}
      <section className="accounts-section">
        <div className="container">
          <div className="section-header">
            <h2 className="section-title">
              {t('home.demo.title')} {t('home.demo.titleGradient')}
            </h2>
            <p className="section-description">
              {t('home.demo.subtitle')} · Mật khẩu mặc định:{' '}
              <code className="inline-code">Password123!</code>
            </p>
          </div>
          <div className="accounts-grid">
            {demoAccounts.map(({ email, role, badgeClass, desc }) => (
              <div key={email} className="account-card" id={`account-${role.toLowerCase()}`}>
                <div className="account-card__top">
                  <span className={`badge ${badgeClass}`}>{role}</span>
                </div>
                <div className="account-email">{email}</div>
                <div className="account-desc">{desc}</div>
              </div>
            ))}
          </div>

          {!healthLoading && (
            <div
              className={`health-banner ${healthStatus?.ok ? 'health-banner--ok' : 'health-banner--err'}`}
              id="health-card"
            >
              {healthStatus?.ok ? <FiCheckCircle size={16} /> : <FiAlertCircle size={16} />}
              <span className="health-banner__text">
                {healthStatus?.ok ? t('home.health.online') : t('home.health.offline')}
              </span>
              {healthStatus?.ok && (
                <span className="health-banner__meta">
                  Uptime {healthStatus.uptime ? `${Math.floor(healthStatus.uptime)}s` : 'N/A'} ·{' '}
                  {healthStatus.environment || 'development'}
                </span>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Footer */}
      <footer className="home-footer">
        <div className="container footer-inner">
          <div className="footer-brand">
            <BrandMark size={20} />
            <span>RoomSync</span>
            <span className="footer-version">Meeting Room Management</span>
          </div>
          <div className="footer-links">
            <a href="/api/health" target="_blank" rel="noreferrer" id="link-api-health">
              API Health
            </a>
            <span className="footer-divider">·</span>
            <a href="http://localhost:5000/api-docs" target="_blank" rel="noreferrer">
              API Docs
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default HomePage;
