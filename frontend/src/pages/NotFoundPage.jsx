import { Link } from 'react-router-dom';
import { FiHome, FiArrowLeft } from 'react-icons/fi';
import { useTranslation } from 'react-i18next';
import './NotFoundPage.css';

const NotFoundPage = () => {
  const { t } = useTranslation();
  return (
    <div className="notfound-page">
      <div className="notfound-content">
        <div className="notfound-code">404</div>
        <h1 className="notfound-title">{t('notFound.title')}</h1>
        <p className="notfound-desc">{t('notFound.desc')}</p>

        <div className="notfound-actions">
          <Link to="/dashboard" className="btn btn--primary btn--md" id="notfound-home-btn">
            <FiHome size={15} /> {t('notFound.backHome')}
          </Link>
          <button
            className="btn btn--secondary btn--md"
            onClick={() => window.history.back()}
            id="notfound-back-btn"
          >
            <FiArrowLeft size={15} /> {t('notFound.back')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default NotFoundPage;
