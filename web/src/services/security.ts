import { record } from "./auth.ts";
import { isId } from "./connections.ts";

/** Account properties used to decide which security controls to show. */
export type SecurityInfo = {
  email: string;
  factor_enabled: boolean;
  privileged: boolean;
};
/** A revocable session with timestamps in Unix seconds. */
export type Session = {
  id: string;
  current: boolean;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
};
/** Only available invitations can be revoked. */
export type Invitation = {
  id: string;
  status: "available" | "expired" | "revoked" | "used";
  expires_at: number;
};

/** Reject values that cannot be represented as dates in the account view. */
function timestamp(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8640000000000
  );
}

/** Validate all three responses together before replacing the security panel. */
export function parseSecurity(
  info: unknown,
  sessions: unknown,
  invitations: unknown,
):
  | { security: SecurityInfo; sessions: Session[]; invitations: Invitation[] }
  | undefined {
  const { email, factor_enabled, privileged } = record(info);
  const rows = record(sessions).sessions,
    invites = record(invitations).invitations;
  if (
    typeof email !== "string" ||
    !email ||
    typeof factor_enabled !== "boolean" ||
    typeof privileged !== "boolean" ||
    !Array.isArray(rows) ||
    rows.length > 20 ||
    !Array.isArray(invites) ||
    invites.length > 50
  )
    return;
  const validSessions: Session[] = [],
    validInvites: Invitation[] = [];
  for (const entry of rows) {
    const { id, current, created_at, last_seen_at, expires_at } = record(entry);
    if (
      !isId(id) ||
      typeof current !== "boolean" ||
      !timestamp(created_at) ||
      !timestamp(last_seen_at) ||
      !timestamp(expires_at)
    )
      return;
    validSessions.push({ id, current, created_at, last_seen_at, expires_at });
  }
  for (const entry of invites) {
    const { id, status, expires_at } = record(entry);
    if (
      !isId(id) ||
      !timestamp(expires_at) ||
      (status !== "available" &&
        status !== "expired" &&
        status !== "revoked" &&
        status !== "used")
    )
      return;
    validInvites.push({ id, status, expires_at });
  }
  return {
    security: { email, factor_enabled, privileged },
    sessions: validSessions,
    invitations: validInvites,
  };
}
