import { record } from "./auth.ts";
/** Visible identity in a connection list. A private display name is omitted. */
export type Person = { id: string; handle: string; display_name?: string };
/** One bounded page with optional pagination and visible-count information. */
export type PeoplePage = {
  items: Person[];
  next_offset?: number;
  visible_count?: number;
  visible_count_exact?: boolean;
};
/** A private list identifier and its owner-defined name. */
export type FriendList = { id: string; name: string };
/** Friendship state and independent follow, mute and block flags. */
export type Relationship = {
  relationship: "none" | "incoming" | "outgoing" | "friends";
  following: boolean;
  muted: boolean;
  blocked: boolean;
};
/** Supported mutations of a connection or suggestion. */
export type Action =
  | "request"
  | "accept"
  | "decline"
  | "cancel"
  | "remove"
  | "follow"
  | "unfollow"
  | "block"
  | "unblock"
  | "mute"
  | "unmute"
  | "dismiss";
/** Accepts canonical lowercase UUIDs except the reserved nil value. */
export function isId(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v !== "00000000-0000-0000-0000-000000000000" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)
  );
}
/** Projects only visible identities and bounded pagination metadata. */
export function parsePeople(value: unknown): PeoplePage | undefined {
  const x = record(value);
  if (!Array.isArray(x.items) || x.items.length > 50) return;
  const items: Person[] = [];
  for (const entry of x.items) {
    const p = record(entry);
    if (
      !isId(p.id) ||
      typeof p.handle !== "string" ||
      !/^[a-z0-9_]{3,32}$/.test(p.handle)
    )
      return;
    items.push({
      id: p.id,
      handle: p.handle,
      ...(typeof p.display_name === "string"
        ? { display_name: p.display_name }
        : {}),
    });
  }
  return {
    items,
    ...(typeof x.visible_count === "number" &&
    x.visible_count === items.length &&
    typeof x.visible_count_exact === "boolean"
      ? {
          visible_count: x.visible_count,
          visible_count_exact: x.visible_count_exact,
        }
      : {}),
    ...(typeof x.next_offset === "number" &&
    Number.isInteger(x.next_offset) &&
    x.next_offset > 0 &&
    x.next_offset <= 10000
      ? { next_offset: x.next_offset }
      : {}),
  };
}
/** Validates list identifiers before they are used in request paths. */
export function parseLists(value: unknown): FriendList[] | undefined {
  const x = record(value);
  if (!Array.isArray(x.items) || x.items.length > 50) return;
  const items: FriendList[] = [];
  for (const item of x.items) {
    const p = record(item);
    if (!isId(p.id) || typeof p.name !== "string") return;
    items.push({ id: p.id, name: p.name });
  }
  return items;
}
/** Requires explicit relationship and safety flags from the server. */
export function parseRelationship(value: unknown): Relationship | undefined {
  const x = record(value);
  if (
    x.relationship !== "none" &&
    x.relationship !== "incoming" &&
    x.relationship !== "outgoing" &&
    x.relationship !== "friends"
  )
    return;
  if (
    typeof x.following !== "boolean" ||
    typeof x.muted !== "boolean" ||
    typeof x.blocked !== "boolean"
  )
    return;
  return {
    relationship: x.relationship,
    following: x.following,
    muted: x.muted,
    blocked: x.blocked,
  };
}
/** Encodes search text independently of the connection filter and page offset. */
export function peoplePath(
  base: string,
  kind: string,
  q: string,
  offset = 0,
): string {
  return base + "?" + new URLSearchParams({ kind, q, offset: String(offset) });
}
