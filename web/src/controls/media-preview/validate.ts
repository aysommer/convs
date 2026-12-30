import { isId } from "../../services/connections.ts";

/** Accept only local preview endpoints and bounded pixel dimensions. */
export function validPreview(
  src: string,
  width: number,
  height: number,
): boolean {
  const match = /^\/api\/v1\/media\/([^/]+)\/preview$/.exec(src);
  return (
    isId(match?.[1]) &&
    [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 8192)
  );
}
