'use strict';

/**
 * Chat visibility is membership-based, never admin-role-based.
 * A site administrator may inspect account data in the admin panel, but must
 * not inherit access to private support, Pak, direct, or order conversations.
 */
function canAccessPrivateChat(row, user, order = null) {
  if (!row || !user) return false;

  const userId = Number(user.id);
  if (!Number.isSafeInteger(userId) || userId < 1) return false;

  const ownerId = Number(row.owner_user_id || 0);
  const isOwnerAccount = ownerId === userId;

  switch (String(row.chat_type || 'support')) {
    case 'support':
    case 'pak':
      return isOwnerAccount;

    case 'direct':
      return Number(row.participant_a_id) === userId ||
        Number(row.participant_b_id) === userId;

    case 'order': {
      const buyerId = Number(row.buyer_id || order?.userId || order?.buyerUserId || 0);
      const sellerId = Number(order?.sellerId || 0);
      return buyerId === userId || sellerId === userId;
    }

    default:
      // Unknown/future chat types fail closed to the explicit chat owner.
      return isOwnerAccount;
  }
}

module.exports = { canAccessPrivateChat };
