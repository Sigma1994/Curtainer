import { count, eq } from 'drizzle-orm';
import { dbSql, isSqlConfigured } from './index.ts';
import { staffUsers } from './schema.ts';

export type StaffRole = 'owner' | 'rep' | 'staff' | 'fundi' | 'pending';

export interface StaffProfile {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: StaffRole;
  isActive: boolean;
}

const configuredOwnerEmails = () =>
  (process.env['OWNER_EMAILS'] ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

// In-memory pre-approved staff list when PostgreSQL is not configured (e.g. unit tests / offline dev)
const localApprovedEmails = new Map<string, { id: number; uid: string; role: StaffRole; fullName: string; isActive: boolean }>();
let localStaffSeq = 1;
let bootstrapOwnerUid: string | null = null;

export function approveLocalStaffEmail(email: string, role: StaffRole = 'staff', fullName = '') {
  const emailLower = email.trim().toLowerCase();
  const existing = localApprovedEmails.get(emailLower);
  localApprovedEmails.set(emailLower, {
    id: existing?.id ?? localStaffSeq++,
    uid: existing?.uid ?? `invited:${emailLower}`,
    role,
    fullName: fullName || existing?.fullName || emailLower,
    isActive: role !== 'pending',
  });
}

export function revokeLocalStaffEmail(email: string) {
  localApprovedEmails.delete(email.trim().toLowerCase());
}

export function resetLocalStaffEmails() {
  localApprovedEmails.clear();
  localStaffSeq = 1;
  bootstrapOwnerUid = null;
}

/**
 * SECURE UPSERT: Unknown Google accounts default to role: 'pending' (isActive: false)
 * unless they are in OWNER_EMAILS, pre-approved by the owner, or the very first bootstrap user.
 */
export async function getOrCreateStaffUser(input: {
  uid: string;
  email: string;
  fullName?: string;
  bootstrapSecret?: string;
}): Promise<StaffProfile> {
  const emailLower = (input.email || '').trim().toLowerCase();
  const ownerList = configuredOwnerEmails();
  const isConfiguredOwner = Boolean(emailLower && ownerList.includes(emailLower));
  const isProd = process.env['NODE_ENV'] === 'production';
  const envBootstrapSecret = (process.env['ADMIN_BOOTSTRAP_SECRET'] ?? '').trim();
  const hasValidBootstrapSecret = Boolean(
    envBootstrapSecret &&
      input.bootstrapSecret &&
      input.bootstrapSecret === envBootstrapSecret
  );

  if (!isSqlConfigured()) {
    const approved = emailLower ? localApprovedEmails.get(emailLower) : undefined;
    let isBootstrapOwner = false;
    if (
      !isConfiguredOwner &&
      !approved &&
      ownerList.length === 0 &&
      localApprovedEmails.size === 0 &&
      (!isProd || hasValidBootstrapSecret)
    ) {
      if (bootstrapOwnerUid === null) {
        bootstrapOwnerUid = input.uid;
        isBootstrapOwner = true;
      } else if (bootstrapOwnerUid === input.uid) {
        isBootstrapOwner = true;
      }
    }
    const role: StaffRole =
      isConfiguredOwner || isBootstrapOwner ? 'owner' : approved?.role ?? 'pending';
    const isActive =
      role === 'owner'
        ? true
        : Boolean(approved && approved.isActive && role !== 'pending');
    return {
      id: approved?.id ?? (isBootstrapOwner ? 1 : 0),
      uid: input.uid,
      email: emailLower || input.email,
      fullName: input.fullName || approved?.fullName || input.email || 'User',
      role,
      isActive,
    };
  }

  try {
    // 1. Check by UID first
    const byUid = await dbSql.select().from(staffUsers).where(eq(staffUsers.uid, input.uid)).limit(1);
    if (byUid.length > 0) {
      const row = byUid[0];
      const shouldPromote = isConfiguredOwner && row.role !== 'owner';
      const role: StaffRole = shouldPromote ? 'owner' : (row.role as StaffRole);
      const isActive = shouldPromote ? true : row.isActive && role !== 'pending';

      if (shouldPromote || (emailLower && row.email !== emailLower) || (input.fullName && row.fullName !== input.fullName)) {
        await dbSql
          .update(staffUsers)
          .set({
            email: emailLower || row.email,
            fullName: input.fullName || row.fullName,
            role,
            isActive,
            updatedAt: new Date(),
          })
          .where(eq(staffUsers.id, row.id));
      }

      return {
        id: row.id,
        uid: row.uid,
        email: emailLower || row.email,
        fullName: input.fullName || row.fullName,
        role,
        isActive,
      };
    }

    // 2. Check if owner pre-invited this email (placeholder UID like 'invited:email')
    if (emailLower) {
      const byEmail = await dbSql.select().from(staffUsers).where(eq(staffUsers.email, emailLower)).limit(1);
      if (byEmail.length > 0) {
        const nextRole: StaffRole = isConfiguredOwner ? 'owner' : (byEmail[0].role as StaffRole);
        const nextActive = isConfiguredOwner ? true : byEmail[0].isActive && nextRole !== 'pending';
        const updated = await dbSql
          .update(staffUsers)
          .set({
            uid: input.uid,
            fullName: input.fullName || byEmail[0].fullName,
            role: nextRole,
            isActive: nextActive,
            updatedAt: new Date(),
          })
          .where(eq(staffUsers.id, byEmail[0].id))
          .returning();
        const u = updated[0];
        return {
          id: u.id,
          uid: u.uid,
          email: u.email,
          fullName: u.fullName,
          role: u.role as StaffRole,
          isActive: u.isActive && u.role !== 'pending',
        };
      }
    }

    // 3. First ever user bootstraps as owner in non-production (or in production only with ADMIN_BOOTSTRAP_SECRET);
    //    when NODE_ENV === 'production' and OWNER_EMAILS is empty without a matching secret, default to 'pending'.
    const totalRes = await dbSql.select({ value: count() }).from(staffUsers);
    const totalUsers = Number(totalRes[0]?.value ?? 0);
    const allowFirstUserBootstrap = totalUsers === 0 && (!isProd || hasValidBootstrapSecret);
    const initialRole: StaffRole = isConfiguredOwner || allowFirstUserBootstrap ? 'owner' : 'pending';

    const inserted = await dbSql
      .insert(staffUsers)
      .values({
        uid: input.uid,
        email: emailLower || input.email,
        fullName: input.fullName || input.email || 'Pending User',
        role: initialRole,
        isActive: initialRole !== 'pending',
      })
      .returning();

    const u = inserted[0];
    return {
      id: u.id,
      uid: u.uid,
      email: u.email,
      fullName: u.fullName,
      role: u.role as StaffRole,
      isActive: u.isActive,
    };
  } catch (error) {
    console.error('Database staff user upsert failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function addOrApproveStaffEmail(input: {
  email: string;
  role?: 'owner' | 'rep' | 'staff' | 'fundi';
  fullName?: string;
}): Promise<StaffProfile> {
  const emailLower = (input.email || '').trim().toLowerCase();
  if (!emailLower || !emailLower.includes('@')) {
    throw new Error('Enter a valid email address.');
  }
  const rawRole = input.role ?? 'rep';
  const role: StaffRole = rawRole === 'owner' ? 'owner' : rawRole === 'staff' ? 'staff' : rawRole === 'fundi' ? 'fundi' : 'rep';
  const fullName = (input.fullName || '').trim() || emailLower.split('@')[0];

  if (!isSqlConfigured()) {
    approveLocalStaffEmail(emailLower, role, fullName);
    const entry = localApprovedEmails.get(emailLower)!;
    return {
      id: entry.id,
      uid: entry.uid,
      email: emailLower,
      fullName: entry.fullName,
      role: entry.role,
      isActive: entry.isActive,
    };
  }

  const existing = await dbSql.select().from(staffUsers).where(eq(staffUsers.email, emailLower)).limit(1);
  if (existing.length > 0) {
    const updated = await dbSql
      .update(staffUsers)
      .set({
        role,
        fullName: fullName || existing[0].fullName,
        isActive: true,
        updatedAt: new Date(),
      })
      .where(eq(staffUsers.id, existing[0].id))
      .returning();
    const u = updated[0];
    return {
      id: u.id,
      uid: u.uid,
      email: u.email,
      fullName: u.fullName,
      role: u.role as StaffRole,
      isActive: u.isActive,
    };
  }

  const inserted = await dbSql
    .insert(staffUsers)
    .values({
      uid: `invited:${emailLower}`,
      email: emailLower,
      fullName,
      role,
      isActive: true,
    })
    .returning();
  const u = inserted[0];
  return {
    id: u.id,
    uid: u.uid,
    email: u.email,
    fullName: u.fullName,
    role: u.role as StaffRole,
    isActive: u.isActive,
  };
}

export async function revokeStaffAccess(idOrEmail: string | number): Promise<boolean> {
  if (!isSqlConfigured()) {
    const target = String(idOrEmail).trim().toLowerCase();
    if (localApprovedEmails.has(target)) {
      localApprovedEmails.delete(target);
      return true;
    }
    for (const [email, entry] of localApprovedEmails.entries()) {
      if (String(entry.id) === target) {
        localApprovedEmails.delete(email);
        return true;
      }
    }
    return false;
  }

  const numericId = Number(idOrEmail);
  if (Number.isFinite(numericId) && numericId > 0) {
    const updated = await dbSql
      .update(staffUsers)
      .set({ role: 'pending', isActive: false, updatedAt: new Date() })
      .where(eq(staffUsers.id, numericId))
      .returning();
    return updated.length > 0;
  }

  const emailLower = String(idOrEmail).trim().toLowerCase();
  const updated = await dbSql
    .update(staffUsers)
    .set({ role: 'pending', isActive: false, updatedAt: new Date() })
    .where(eq(staffUsers.email, emailLower))
    .returning();
  return updated.length > 0;
}

export async function listAllStaffUsers(): Promise<StaffProfile[]> {
  if (!isSqlConfigured()) {
    return Array.from(localApprovedEmails.entries()).map(([email, entry]) => ({
      id: entry.id,
      uid: entry.uid,
      email,
      fullName: entry.fullName,
      role: entry.role,
      isActive: entry.isActive,
    }));
  }
  try {
    const rows = await dbSql.select().from(staffUsers);
    return rows.map((u) => ({
      id: u.id,
      uid: u.uid,
      email: u.email,
      fullName: u.fullName,
      role: u.role as StaffRole,
      isActive: u.isActive,
    }));
  } catch (error) {
    console.error('Failed to list staff users:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export const listStaffMembers = listAllStaffUsers;
export const inviteOrApproveStaffEmail = addOrApproveStaffEmail;
export const removeStaffAccess = revokeStaffAccess;
