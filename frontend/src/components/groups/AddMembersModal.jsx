import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FiSearch, FiX, FiCheck, FiUsers } from 'react-icons/fi';
import toast from 'react-hot-toast';
import Modal from '../common/Modal';
import groupService, { getApiErrorMessage } from '../../services/group.service';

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
 * AddMembersModal — debounced user search (excluding current group members)
 * with multi-select chips to invite colleagues into an existing group.
 */
function AddMembersModal({ isOpen, groupId, onClose, onAdded }) {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedUsers, setSelectedUsers] = useState([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    if (!isOpen) return;
    setSearchQuery('');
    setSearchResults([]);
    setSelectedUsers([]);
    setIsSubmitting(false);
  }, [isOpen, groupId]);

  const fetchUsers = useCallback(
    async (query) => {
      if (!groupId) return;
      const seq = ++searchSeqRef.current;
      setIsSearching(true);
      try {
        const res = await groupService.searchUsers(query, groupId);
        if (seq !== searchSeqRef.current) return;
        setSearchResults(Array.isArray(res?.data) ? res.data : []);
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
    [groupId]
  );

  useEffect(() => {
    if (!isOpen || !groupId) return undefined;
    const timer = setTimeout(() => {
      fetchUsers(searchQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [isOpen, groupId, searchQuery, fetchUsers]);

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
    if (!groupId || selectedUsers.length === 0 || isSubmitting) return;

    setIsSubmitting(true);
    try {
      const res = await groupService.addMembers(
        groupId,
        selectedUsers.map((u) => u.id)
      );
      toast.success(t('groups.toasts.addMembersSuccess'));
      onAdded?.(res?.data || null);
      onClose?.();
    } catch (err) {
      toast.error(getApiErrorMessage(err, t('groups.toasts.addMembersError')));
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectedIds = new Set(selectedUsers.map((u) => u.id));

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('groups.members.addModal.title')}>
      <form className="group-modal-form" onSubmit={handleSubmit}>
        <div className="form-group">
          <div className="group-picker-header">
            <label htmlFor="add-members-search" className="form-label">
              {t('common.search')}
            </label>
            {selectedUsers.length > 0 && (
              <span className="group-picker-count">
                {t('groups.members.addModal.selectedCount', { count: selectedUsers.length })}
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
              id="add-members-search"
              type="text"
              className="form-input group-search-box__input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('groups.members.addModal.searchPlaceholder')}
              autoFocus
              disabled={isSubmitting}
            />
          </div>

          <div className="group-user-results" role="listbox" aria-multiselectable="true">
            {isSearching ? (
              <div className="group-user-results__state">
                {t('groups.members.addModal.searching')}
              </div>
            ) : searchResults.length === 0 ? (
              <div className="group-user-results__state">
                <FiUsers size={16} />
                <span>{t('groups.members.addModal.noUsersFound')}</span>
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

        <div className="group-modal-actions">
          <button
            type="button"
            className="btn btn--secondary"
            onClick={onClose}
            disabled={isSubmitting}
          >
            {t('groups.members.addModal.cancel')}
          </button>
          <button
            type="submit"
            className="btn btn--primary"
            disabled={isSubmitting || selectedUsers.length === 0}
          >
            {isSubmitting
              ? t('groups.members.addModal.submitting')
              : t('groups.members.addModal.submit')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default AddMembersModal;
