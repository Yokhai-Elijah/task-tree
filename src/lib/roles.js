// Roles, from least to most access. The database enforces all of this; these
// helpers only decide what the interface shows.

const RANK = { member: 0, lead: 1, admin: 2, owner: 3 };

export const ROLE_LABEL = { member: 'Member', lead: 'Lead', admin: 'Admin', owner: 'Owner' };

export const ROLE_HELP = {
  member: 'Can create, edit, connect and complete tasks, and chat.',
  lead: 'Also assigns anyone, deletes from the bin, removes any message or link, and invites members.',
  admin: 'Also flags key tasks, changes roles, invites leads and admins, and removes people.',
  owner: "Full access. Can't be removed or demoted by anyone. Can hand ownership to someone else.",
};

export const isLead = (p) => (RANK[p?.role] ?? -1) >= RANK.lead;
export const isAdmin = (p) => (RANK[p?.role] ?? -1) >= RANK.admin;
export const isOwner = (p) => p?.role === 'owner';
export const roleRank = (role) => RANK[role] ?? -1;
