import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FiSearch, FiX, FiCheck, FiUsers } from 'react-icons/fi';
import toast from 'react-hot-toast';
import Modal from '../common/Modal';
import groupService, { getApiErrorMessage } from '../../services/group.service';
import { useAuth } from '../../context/AuthContext';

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

/**
 * CreateGroupModal — creates a new meeting group (with initial member picker)
 * or edits an existing group's name and description.
 *
 * Props:
 *   isOpen        {boolean}
 *   onClose       {Function}
 *   onSaved       {Function}  Called with saved group object
 *   mode          {'create' | 'edit'}
 *   initialGroup  {object|null}
 */
function CreateGroupModal({ isOpen, onClose, onSaved, mode = 'create', initialGroup = null }) {
  const { t } = useTranslation();
  const { user: currentUser } = useAuth();
  const isEdit = mode === 'edit' && Boolean(initialGroup);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Member picker state (create mode only)
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedUsers, setSelectedUsers] = useState([]);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    if (!isOpen) return;
    if (isEdit && initialGroup) {
      setName(initialGroup.name || '');
      setDescription(initialGroup.description || '');
    } else {
      setName('');
      setDescription('');
    }
    setErrors({});
    setSearchQuery('');
    setSearchResults([]);
    setSelectedUsers([]);
    setIsSubmitting(false);
  }, [isOpen, isEdit, initialGroup]);

  const fetchUsers = useCallback(
    async (query) => {
      const seq = ++searchSeqRef.current;
      setIsSearching(true);
      try {
        const res = await groupService.searchUsers(query);
        if (seq !== searchSeqRef.current) return;
        const users = Array.isArray(res?.data) ? res.data : [];
        setSearchResults(users.filter((u) => u.id !== currentUser?.id));
      } catch {
        if (seq === searchSeqRef.current) {
          setSearchResults([]);
        }
      } finally {
        if (seq === searchSeqRef.current) {
          setIsSearching(false);
        }
      }
    },
    [currentUser?.id]
  );

  // Debounced user search in create mode
  useEffect(() => {
    if (!isOpen || isEdit) return undefined;
    const timer = setTimeout(() => {
      fetchUsers(searchQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [isOpen, isEdit, searchQuery, fetchUsers]);

  const validate = () => {
    const nextErrors = {};
    const trimmedName = name.trim();
    const trimmedDesc = description.trim();

    if (!trimmedName) {
      nextErrors.name = t('groups.createModal.validation.nameRequired');
    } else if (trimmedName.length < 2) {
      nextErrors.name = t('groups.createModal.validation.nameMinLength');
    } else if (trimmedName.length > 100) {
      nextErrors.name = t('groups.createModal.validation.nameMaxLength');
    }

    if (trimmedDesc.length > 500) {
      nextErrors.description = t('groups.createModal.validation.descriptionMaxLength');
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const toggleUser = (candidate) => {
    setSelectedUsers((prev) => {
      const exists = prev.some((u) => u.id === candidate.id);
      if (exists) {
        return prev.filter((u) => u.id !== candidate.id);
      }
      if (prev.length >= 50) return prev;
      return [...prev, candidate];
    });
  };

  const removeSelectedUser = (userId) => {
    setSelectedUsers((prev) => prev.filter((u) => u.id !== userId));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validate() || isSubmitting) return;

    setIsSubmitting(true);
    try {
      const trimmedName = name.trim();
      const trimmedDesc = description.trim();

      if (isEdit) {
        const res = await groupService.updateGroup(initialGroup.id, {
          name: trimmedName,
          description: trimmedDesc || null,
        });
        toast.success(t('groups.toasts.updateSuccess'));
        onSaved?.(res?.data || null);
      } else {
        const res = await groupService.createGroup({
          name: trimmedName,
          description: trimmedDesc || null,
          memberIds: selectedUsers.map((u) => u.id),
        });
        toast.success(t('groups.toasts.createSuccess'));
        onSaved?.(res?.data || null);
      }
      onClose?.();
    } catch (err) {
      const message = getApiErrorMessage(
        err,
        t(isEdit ? 'groups.toasts.updateError' : 'groups.toasts.createError')
      );
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectedIds = new Set(selectedUsers.map((u) => u.id));
  const modalTitle = isEdit ? t('groups.editModal.title') : t('groups.createModal.title');

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={modalTitle}>
      <form className="group-modal-form" onSubmit={handleSubmit} noValidate>
        <div className="form-group">
          <label htmlFor="group-name-input" className="form-label">
            {t(isEdit ? 'groups.editModal.nameLabel' : 'groups.createModal.nameLabel')}{' '}
            <span className="form-required">*</span>
          </label>
          <input
            id="group-name-input"
            type="text"
            className={`form-input ${errors.name ? 'form-input--error' : ''}`}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
            }}
            placeholder={t(
              isEdit ? 'groups.editModal.namePlaceholder' : 'groups.createModal.namePlaceholder'
            )}
            maxLength={100}
            autoFocus
            disabled={isSubmitting}
          />
          {errors.name && <p className="form-error">{errors.name}</p>}
        </div>

        <div className="form-group">
          <label htmlFor="group-description-input" className="form-label">
            {t(isEdit ? 'groups.editModal.descriptionLabel' : 'groups.createModal.descriptionLabel')}
          </label>
          <textarea
            id="group-description-input"
            className={`form-input group-modal-textarea ${errors.description ? 'form-input--error' : ''}`}
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              if (errors.description) setErrors((prev) => ({ ...prev, description: undefined }));
            }}
            placeholder={t(
              isEdit
                ? 'groups.editModal.descriptionPlaceholder'
                : 'groups.createModal.descriptionPlaceholder'
            )}
            rows={3}
            maxLength={500}
            disabled={isSubmitting}
          />
          {errors.description && <p className="form-error">{errors.description}</p>}
        </div>

        {!isEdit && (
          <div className="form-group">
            <div className="group-picker-header">
              <label htmlFor="group-member-search" className="form-label">
                {t('groups.createModal.membersLabel')}
              </label>
              {selectedUsers.length > 0 && (
                <span className="group-picker-count">
                  {t('groups.createModal.selectedCount', { count: selectedUsers.length })}
                </span>
              )}
            </div>

            {selectedUsers.length > 0 && (
              <div className="group-chips">
                {selectedUsers.map((selected) => (
                  <span key={selected.id} className="group-chip">
                    <span className="group-chip__label">{selected.fullName}</span>
                    <button
                      type="button"
                      className="group-chip__remove"
                      onClick={() => removeSelectedUser(selected.id)}
                      aria-label={t('common.delete')}
                      disabled={isSubmitting}
                    >
                      <FiX size={13} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="group-search-box">
              <FiSearch className="group-search-box__icon" size={15} />
              <input
                id="group-member-search"
                type="text"
                className="form-input group-search-box__input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('groups.createModal.searchUsersPlaceholder')}
                disabled={isSubmitting}
              />
            </div>

            <div className="group-user-results" role="listbox" aria-multiselectable="true">
              {isSearching ? (
                <div className="group-user-results__state">
                  {t('groups.createModal.searchingUsers')}
                </div>
              ) : searchResults.length === 0 ? (
                <div className="group-user-results__state">
                  <FiUsers size={16} />
                  <span>{t('groups.createModal.noUsersFound')}</span>
                </div>
              ) : (
                searchResults.map((candidate) => {
                  const isSelected = selectedIds.has(candidate.id);
                  const avatarSrc = resolveAvatarUrl(candidate.avatar);
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`group-user-option ${isSelected ? 'group-user-option--selected' : ''}`}
                      onClick={() => toggleUser(candidate)}
                      disabled={isSubmitting}
                    >
                      <span className="group-avatar group-avatar--sm">
                        {avatarSrc ? (
                          <img src={avatarSrc} alt="" className="group-avatar__img" />
                        ) : (
                          getInitials(candidate.fullName)
                        )}
                      </span>
                      <span className="group-user-option__meta">
                        <span className="group-user-option__name">{candidate.fullName}</span>
                        <span className="group-user-option__email">
                          {candidate.email}
                          {candidate.department ? ` · ${candidate.department}` : ''}
                        </span>
                      </span>
                      <span
                        className={`group-user-option__check ${isSelected ? 'group-user-option__check--active' : ''}`}
                      >
                        {isSelected && <FiCheck size={13} />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        <div className="group-modal-actions">
          <button
            type="button"
            className="btn btn--secondary"
            onClick={onClose}
            disabled={isSubmitting}
          >
            {t(isEdit ? 'groups.editModal.cancel' : 'groups.createModal.cancel')}
          </button>
          <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
            {isSubmitting
              ? t(isEdit ? 'groups.editModal.submitting' : 'groups.createModal.submitting')
              : t(isEdit ? 'groups.editModal.submit' : 'groups.createModal.submit')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default CreateGroupModal;
