import { count, eq } from 'drizzle-orm';
import { dbSql, isSqlConfigured } from './index.ts';
import { staffUsers } from './schema.ts';

export type StaffRole = 'owner' | 'staff' | 'fundi' | 'pending';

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

/**
 * Atomic upsert for a Firebase-authenticated user.
 * Promotes the first authenticated user (or an email listed in OWNER_EMAILS) to 'owner'.
 */
export async function getOrCreateStaffUser(input: {
  uid: string;
  email: string;
  fullName?: string;
}): Promise<StaffProfile> {
  const emailLower = (input.email || '').trim().toLowerCase();
  const isConfiguredOwner = emailLower && configuredOwnerEmails().includes(emailLower);

  if (!isSqlConfigured()) {
    return {
      id: 1,
      uid: input.uid,
      email: input.email,
      fullName: input.fullName || input.email || 'Staff Member',
      role: isConfiguredOwner ? 'owner' : 'staff',
      isActive: true,
    };
  }

  try {
    const existing = await dbSql
      .select()
      .from(staffUsers)
      .where(eq(staffUsers.uid, input.uid))
      .limit(1);

    if (existing.length > 0) {
      const row = existing[0];
      const shouldPromote = isConfiguredOwner && row.role !== 'owner';
      const updated = await dbSql
        .update(staffUsers)
        .set({
          email: input.email || row.email,
          fullName: input.fullName || row.fullName,
          role: shouldPromote ? 'owner' : row.role,
          updatedAt: new Date(),
        })
        .where(eq(staffUsers.uid, input.uid))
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

    const totalRes = await dbSql.select({ value: count() }).from(staffUsers);
    const totalUsers = Number(totalRes[0]?.value ?? 0);
    const initialRole: StaffRole = totalUsers === 0 || isConfiguredOwner ? 'owner' : 'staff';

    const inserted = await dbSql
      .insert(staffUsers)
      .values({
        uid: input.uid,
        email: input.email,
        fullName: input.fullName || input.email || 'Staff Member',
        role: initialRole,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: staffUsers.uid,
        set: {
          email: input.email,
          fullName: input.fullName || input.email || 'Staff Member',
          updatedAt: new Date(),
        },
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

export async function listAllStaffUsers(): Promise<StaffProfile[]> {
  if (!isSqlConfigured()) return [];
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
