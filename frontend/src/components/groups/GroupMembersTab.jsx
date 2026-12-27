import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { FiUserPlus, FiUserMinus, FiLogOut, FiArrowUp, FiArrowDown } from 'react-icons/fi';
import toast from 'react-hot-toast';
import Modal from '../common/Modal';
import AddMembersModal from './AddMembersModal';
import groupService from '../../services/group.service';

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
 * GroupMembersTab — displays members with live online presence dots,
 * role pills, owner controls (add, promote/demote, remove), and leave group.
 */
function GroupMembersTab({
  group,
  onlineUserIds,
  currentUserId,
  currentUserRole,
  onMembersChanged,
  onLeftGroup,
}) {
  const { t } = useTranslation();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [pendingRemove, setPendingRemove] = useState(null);
  const [isLeaveOpen, setIsLeaveOpen] = useState(false);
  const [busyUserId, setBusyUserId] = useState(null);
  const [isLeaving, setIsLeaving] = useState(false);

  const isOwner = currentUserRole === 'owner';
  const members = useMemo(() => group?.members || [], [group?.members]);
  const onlineSet = useMemo(() => new Set(onlineUserIds || []), [onlineUserIds]);
  const ownerCount = useMemo(
    () => members.filter((m) => m.role === 'owner').length,
    [members]
  );

  const handleToggleRole = async (member) => {
    if (!group?.id || busyUserId) return;
    const nextRole = member.role === 'owner' ? 'member' : 'owner';
    setBusyUserId(member.userId);
    try {
      await groupService.updateMemberRole(group.id, member.userId, nextRole);
      toast.success(t('groups.toasts.roleUpdated'));
      onMembersChanged?.();
    } catch (err) {
      toast.error(err?.response?.data?.message || t('groups.toasts.roleUpdateError'));
    } finally {
      setBusyUserId(null);
    }
  };

  const handleConfirmRemove = async () => {
    if (!group?.id || !pendingRemove || busyUserId) return;
    setBusyUserId(pendingRemove.userId);
    try {
      await groupService.removeMember(group.id, pendingRemove.userId);
      toast.success(t('groups.toasts.removeMemberSuccess'));
      setPendingRemove(null);
      onMembersChanged?.();
    } catch (err) {
      toast.error(err?.response?.data?.message || t('groups.toasts.removeMemberError'));
    } finally {
      setBusyUserId(null);
    }
  };

  const handleConfirmLeave = async () => {
    if (!group?.id || !currentUserId || isLeaving) return;
    setIsLeaving(true);
    try {
      const res = await groupService.removeMember(group.id, currentUserId);
      toast.success(t('groups.toasts.leaveGroupSuccess'));
      setIsLeaveOpen(false);
      onLeftGroup?.(group.id, Boolean(res?.data?.deleted));
    } catch (err) {
      toast.error(err?.response?.data?.message || t('groups.toasts.removeMemberError'));
    } finally {
      setIsLeaving(false);
    }
  };

  const isSoleOwner = isOwner && ownerCount <= 1;

  return (
    <div className="group-tab-pane">
      <div className="group-section-toolbar">
        <h3 className="group-section-title">
          {t('groups.members.title')} ({members.length})
        </h3>
        <div className="group-section-toolbar__actions">
          {isOwner && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => setIsAddOpen(true)}
            >
              <FiUserPlus size={14} />
              <span>{t('groups.members.addMembersBtn')}</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => setIsLeaveOpen(true)}
          >
            <FiLogOut size={14} />
            <span>{t('groups.members.leaveGroup')}</span>
          </button>
        </div>
      </div>

      <div className="group-members-list">
        {members.map((member) => {
          const isOnline = onlineSet.has(member.userId);
          const isSelf = member.userId === currentUserId;
          const isMemberOwner = member.role === 'owner';
          const avatarSrc = resolveAvatarUrl(member.user?.avatar);
          const isBusy = busyUserId === member.userId;

          return (
            <div key={member.userId} className="group-member-row">
              <div className="group-member-row__identity">
                <div className="group-avatar-wrap">
                  <div className="group-avatar">
                    {avatarSrc ? (
                      <img src={avatarSrc} alt="" className="group-avatar__img" />
                    ) : (
                      getInitials(member.user?.fullName)
                    )}
                  </div>
                  <span
                    className={`group-presence-dot ${isOnline ? 'group-presence-dot--online' : ''}`}
                    title={isOnline ? t('groups.members.onlineBadge') : undefined}
                  />
                </div>

                <div className="group-member-row__info">
                  <div className="group-member-row__name-line">
                    <span className="group-member-row__name">{member.user?.fullName}</span>
                    <span
                      className={`group-role-pill ${
                        isMemberOwner ? 'group-role-pill--owner' : 'group-role-pill--member'
                      }`}
                    >
                      {t(`groups.members.roles.${member.role}`)}
                    </span>
                    {isOnline && (
                      <span className="group-online-label">
                        {t('groups.members.onlineBadge')}
                      </span>
                    )}
                  </div>
                  <span className="group-member-row__email">
                    {member.user?.email}
                    {member.user?.department ? ` · ${member.user.department}` : ''}
                  </span>
                </div>
              </div>

              {isOwner && !isSelf && (
                <div className="group-member-row__actions">
                  {(!isMemberOwner || ownerCount > 1) && (
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => handleToggleRole(member)}
                      disabled={isBusy}
                      title={
                        isMemberOwner
                          ? t('groups.members.demote')
                          : t('groups.members.promote')
                      }
                    >
                      {isMemberOwner ? <FiArrowDown size={13} /> : <FiArrowUp size={13} />}
                      <span className="group-member-action-label">
                        {isMemberOwner
                          ? t('groups.members.demote')
                          : t('groups.members.promote')}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="group-icon-btn group-icon-btn--danger"
                    onClick={() => setPendingRemove(member)}
                    disabled={isBusy}
                    title={t('groups.members.remove')}
                    aria-label={t('groups.members.remove')}
                  >
                    <FiUserMinus size={15} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Add Members Modal */}
      <AddMembersModal
        isOpen={isAddOpen}
        groupId={group?.id}
        onClose={() => setIsAddOpen(false)}
        onAdded={() => onMembersChanged?.()}
      />

      {/* Remove Member Confirmation */}
      <Modal
        isOpen={Boolean(pendingRemove)}
        onClose={() => !busyUserId && setPendingRemove(null)}
        title={t('groups.members.removeConfirmTitle')}
      >
        <div className="confirm-dialog">
          <p className="confirm-dialog__message">
            {t('groups.members.removeConfirmMessage', {
              name: pendingRemove?.user?.fullName || '',
            })}
          </p>
          <div className="confirm-dialog__actions">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => setPendingRemove(null)}
              disabled={Boolean(busyUserId)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={handleConfirmRemove}
              disabled={Boolean(busyUserId)}
            >
              {busyUserId ? t('groups.deleteModal.deleting') : t('common.confirm')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Leave Group Confirmation */}
      <Modal
        isOpen={isLeaveOpen}
        onClose={() => !isLeaving && setIsLeaveOpen(false)}
        title={t('groups.members.leaveConfirmTitle')}
      >
        <div className="confirm-dialog">
          <p className="confirm-dialog__message">
            {t('groups.members.leaveConfirmMessage', { name: group?.name || '' })}
          </p>
          {isSoleOwner && (
            <p className="group-modal-note">{t('groups.members.leaveLastOwnerNote')}</p>
          )}
          <div className="confirm-dialog__actions">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => setIsLeaveOpen(false)}
              disabled={isLeaving}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={handleConfirmLeave}
              disabled={isLeaving}
            >
              {isLeaving ? t('groups.deleteModal.deleting') : t('groups.members.leaveGroup')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default GroupMembersTab;
