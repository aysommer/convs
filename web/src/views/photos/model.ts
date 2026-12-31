import { record } from "@/services/auth";
import { isId } from "@/services/connections";
/** Only the owner receives explicit grants. */
export type Album = {
  id: string;
  title: string;
  description: string;
  cover: string | null;
  revision: number;
  position: number;
  comments: boolean;
  audience: "private" | "friends" | "members";
  grants: string[];
};
/** A saved photo retains its source album and access policy. */
export type Photo = {
  id: string;
  album: string;
  caption: string;
  alt: string;
  revision: number;
  deleted: boolean;
  saved: boolean;
};
export type Library = { mine: boolean; albums: Album[]; photos: Photo[] };
export type Update = (body: Record<string, unknown>) => Promise<boolean>;
/** Reject an entire malformed projection before building media URLs. */
export function parseLibrary(input: unknown): Library | undefined {
  const d = record(input);
  if (
    typeof d.mine !== "boolean" ||
    !Array.isArray(d.albums) ||
    !Array.isArray(d.photos) ||
    d.albums.length > 50 ||
    d.photos.length > 400
  )
    return;
  for (const item of d.albums) {
    const a = record(item);
    if (
      !isId(a.id) ||
      !(a.cover === null || isId(a.cover)) ||
      typeof a.title !== "string" ||
      typeof a.description !== "string" ||
      !Number.isSafeInteger(a.position) ||
      !Number.isSafeInteger(a.revision) ||
      typeof a.comments !== "boolean" ||
      !["private", "friends", "members"].includes(String(a.audience)) ||
      !Array.isArray(a.grants) ||
      !a.grants.every((x) => typeof x === "string")
    )
      return;
  }
  for (const item of d.photos) {
    const p = record(item);
    if (
      !isId(p.id) ||
      !isId(p.album) ||
      typeof p.caption !== "string" ||
      typeof p.alt !== "string" ||
      typeof p.saved !== "boolean" ||
      typeof p.deleted !== "boolean" ||
      !Number.isSafeInteger(p.revision)
    )
      return;
  }
  return { mine: d.mine, albums: d.albums, photos: d.photos };
}
