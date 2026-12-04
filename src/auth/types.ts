import type { Role } from '../api/contract.js';

/** The signed-in person (from a session cookie or a Claude connector's grant). */
export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: Role;
}

const RANK: Record<Role, number> = { viewer: 1, approver: 2, owner: 3 };

/** viewer < approver < owner. */
export function hasRole(user: Pick<AuthUser, 'role'>, needed: Role): boolean {
  return RANK[user.role] >= RANK[needed];
}
