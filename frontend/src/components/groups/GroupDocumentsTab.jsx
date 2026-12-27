import { useState, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FiUpload,
  FiSearch,
  FiDownload,
  FiTrash2,
  FiFileText,
  FiImage,
  FiArchive,
  FiFile,
  FiFolder,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import Modal from '../common/Modal';
import groupService, { getApiErrorMessage } from '../../services/group.service';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ACCEPTED_FILE_TYPES =
  '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,.zip';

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

const formatDateTime = (value, locale) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
};

/**
 * GroupDocumentsTab — shared group document repository with 10MB client check,
 * optional chat announcement, search filter, authenticated Blob download, and delete.
 */
function GroupDocumentsTab({
  groupId,
  documents,
  isLoading,
  onUploaded,
  onDeleted,
  currentUserId,
  currentUserRole,
  systemRole,
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language?.startsWith('en') ? 'en-US' : 'vi-VN';
  const fileInputRef = useRef(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [postToChat, setPostToChat] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);
  const [pendingDeleteDoc, setPendingDeleteDoc] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const isOwner = currentUserRole === 'owner';
  const isAdmin = systemRole === 'admin';

  const canDeleteDoc = (doc) => isAdmin || isOwner || doc.uploadedById === currentUserId;

  const filteredDocuments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter(
      (doc) =>
        doc.originalName?.toLowerCase().includes(q) ||
        doc.uploadedBy?.fullName?.toLowerCase().includes(q)
    );
  }, [documents, searchQuery]);

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !groupId || isUploading) return;

    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error(t('groups.toasts.fileTooLarge'));
      return;
    }

    setIsUploading(true);
    try {
      const res = await groupService.uploadDocument(groupId, file, postToChat);
      toast.success(t('groups.toasts.uploadSuccess'));
      if (res?.data?.document) {
        onUploaded?.(res.data.document, res.data.message || null);
      }
    } catch (err) {
      toast.error(getApiErrorMessage(err, t('groups.toasts.uploadError')));
    } finally {
      setIsUploading(false);
    }
  };

  const handleDownload = async (doc) => {
    if (!doc?.id || !groupId) return;
    setDownloadingId(doc.id);
    try {
      await groupService.downloadDocument(groupId, doc.id, doc.originalName);
    } catch {
      toast.error(t('groups.toasts.downloadError'));
    } finally {
      setDownloadingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDeleteDoc?.id || !groupId || isDeleting) return;
    setIsDeleting(true);
    try {
      await groupService.deleteDocument(groupId, pendingDeleteDoc.id);
      onDeleted?.(pendingDeleteDoc.id);
      setPendingDeleteDoc(null);
      toast.success(t('groups.toasts.deleteDocSuccess'));
    } catch (err) {
      toast.error(getApiErrorMessage(err, t('groups.toasts.deleteDocError')));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="group-tab-pane">
      <div className="group-docs-toolbar">
        <div className="group-docs-toolbar__left">
          <div className="group-search-box group-docs-search">
            <FiSearch className="group-search-box__icon" size={15} />
            <input
              type="text"
              className="form-input group-search-box__input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('common.search')}
              aria-label={t('common.search')}
            />
          </div>
          <label className="group-checkbox-label">
            <input
              type="checkbox"
              checked={postToChat}
              onChange={(e) => setPostToChat(e.target.checked)}
              disabled={isUploading}
            />
            <span>{t('groups.documents.postToChatLabel')}</span>
          </label>
        </div>

        <div className="group-docs-toolbar__right">
          <input
            ref={fileInputRef}
            type="file"
            className="sr-only"
            accept={ACCEPTED_FILE_TYPES}
            onChange={handleFileChange}
            disabled={isUploading}
          />
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
          >
            <FiUpload size={14} />
            <span>
              {isUploading ? t('groups.documents.uploading') : t('groups.documents.uploadBtn')}
            </span>
          </button>
        </div>
      </div>

      <p className="group-docs-hint">{t('groups.documents.uploadHint')}</p>

      {isLoading ? (
        <div className="group-pane-state">
          <span>{t('groups.documents.loading')}</span>
        </div>
      ) : filteredDocuments.length === 0 ? (
        <div className="group-pane-state">
          <div className="group-pane-state__icon">
            <FiFolder size={28} />
          </div>
          <h4 className="group-pane-state__title">{t('groups.documents.emptyTitle')}</h4>
          <p className="group-pane-state__desc">{t('groups.documents.emptyDesc')}</p>
        </div>
      ) : (
        <div className="group-table-wrap">
          <table className="group-table">
            <thead>
              <tr>
                <th>{t('groups.documents.fileName')}</th>
                <th>{t('groups.documents.fileSize')}</th>
                <th>{t('groups.documents.uploadedBy')}</th>
                <th>{t('groups.documents.uploadedAt')}</th>
                <th className="group-table__actions-col">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {filteredDocuments.map((doc) => (
                <tr key={doc.id}>
                  <td>
                    <div className="group-doc-cell">
                      <span className="group-doc-cell__icon">
                        {getFileIcon(doc.mimeType, doc.originalName)}
                      </span>
                      <div className="group-doc-cell__info">
                        <span className="group-doc-cell__name" title={doc.originalName}>
                          {doc.originalName}
                        </span>
                        <span className="group-doc-cell__ext">
                          {getFileExtension(doc.originalName)}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td className="group-table__nowrap">{formatFileSize(doc.sizeBytes)}</td>
                  <td className="group-table__nowrap">{doc.uploadedBy?.fullName || '—'}</td>
                  <td className="group-table__nowrap">{formatDateTime(doc.createdAt, locale)}</td>
                  <td>
                    <div className="group-table__actions">
                      <button
                        type="button"
                        className="group-icon-btn"
                        onClick={() => handleDownload(doc)}
                        disabled={downloadingId === doc.id}
                        title={t('groups.documents.download')}
                        aria-label={t('groups.documents.download')}
                      >
                        <FiDownload size={15} />
                      </button>
                      {canDeleteDoc(doc) && (
                        <button
                          type="button"
                          className="group-icon-btn group-icon-btn--danger"
                          onClick={() => setPendingDeleteDoc(doc)}
                          title={t('groups.documents.delete')}
                          aria-label={t('groups.documents.delete')}
                        >
                          <FiTrash2 size={15} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        isOpen={Boolean(pendingDeleteDoc)}
        onClose={() => !isDeleting && setPendingDeleteDoc(null)}
        title={t('groups.documents.confirmDeleteTitle')}
      >
        <div className="confirm-dialog">
          <p className="confirm-dialog__message">
            {t('groups.documents.confirmDeleteMessage', {
              name: pendingDeleteDoc?.originalName || '',
            })}
          </p>
          <div className="confirm-dialog__actions">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => setPendingDeleteDoc(null)}
              disabled={isDeleting}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={handleConfirmDelete}
              disabled={isDeleting}
            >
              {isDeleting ? t('groups.deleteModal.deleting') : t('groups.documents.delete')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default GroupDocumentsTab;
