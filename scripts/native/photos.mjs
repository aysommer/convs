import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

/** Exercise the real decoder, per-reader checks, recovery and range responses. */
export async function testPhotos({ req, base, a, other, winner, connect }) {
  const write = async (body, cookie = a, status = 200) =>
    (await req("photos", "POST", body, cookie, status)).data;
  const create = (title) =>
    write({
      action: "album",
      title,
      description: "",
      position: 0,
      audience: "private",
      comments: false,
      confirm: false,
      revision: 0,
    });
  const album = (await create("First")).id;
  const owner = (await req("viewer", "GET", undefined, a)).data.account;
  const url =
    base + "/api/v1/photos/upload?album=" + album + "&request=" + randomUUID();
  const upload = (body) =>
    fetch(url, { method: "POST", headers: { origin: base, cookie: a }, body });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAYAAAAEAQMAAACXytwAAAAAA1BMVEUAAP+KeNJXAAAAC0lEQVQI12NggAAAAAgAAS8g3TEAAAAASUVORK5CYII=",
    "base64",
  );
  assert.equal((await upload("invalid")).status, 422);
  const admin = await connect();
  await admin.query("UPDATE convs.host_controls SET uploads_enabled=false");
  assert.equal((await upload(png)).status, 403);
  await admin.query("UPDATE convs.host_controls SET uploads_enabled=true");
  await admin.end();
  const uploaded = await upload(png);
  assert.equal(uploaded.status, 200);
  const { id } = await uploaded.json();
  assert.equal((await (await upload(png)).json()).id, id);
  const read = (kind, cookie = other, range = "") =>
    fetch(base + "/api/v1/photos/" + id + "/" + kind, {
      headers: { cookie, ...(range ? { range } : {}) },
    });
  const list = async () =>
    (await req("photos?owner=" + owner, "GET", undefined, other)).data;
  assert.equal((await list()).albums.length, 0);
  assert.equal((await read("thumb")).status, 404);
  await write({ action: "grant", album, handle: winner, allow: true });
  assert.equal((await list()).photos.length, 1);
  await write({ action: "save", id, save: true }, other);
  await write({ action: "cover", id });
  await write({ action: "portrait", id, x: 50, y: 50 });
  const portrait = () =>
    fetch(base + "/api/v1/photos/" + owner + "/portrait", {
      headers: { cookie: a },
    });
  assert.equal((await portrait()).status, 200);
  await write({ action: "portrait", id, x: 110, y: 50 }, a, 422);
  assert.equal((await portrait()).status, 200);
  for (const size of ["full", "thumb"]) {
    const r = await read(size, other, "bytes=0-1");
    assert.equal(r.status, 206);
    assert.match(r.headers.get("cache-control"), /no-store/);
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [255, 216]);
  }
  await write({ action: "grant", album, handle: winner, allow: false });
  for (const size of ["full", "thumb"]) {
    assert.equal((await read(size)).status, 404);
    assert.equal((await read(size, other, "bytes=0-1")).status, 404);
  }
  assert.equal(
    (await req("photos", "GET", undefined, other)).data.photos.length,
    0,
  );
  const move = {
    action: "move",
    id,
    album: (await create("Second")).id,
    revision: 1,
    confirm: false,
  };
  await write(move, a, 409);
  await write({ ...move, confirm: true });
  await write({ action: "trash", id, revision: 2, restore: false });
  assert.equal((await read("full", a)).status, 404);
  assert.equal((await portrait()).status, 404);
  await write({ action: "trash", id, revision: 3, restore: true });
  assert.equal((await read("full", a)).status, 200);
  if (process.env.CONVS_PHOTO_BROWSER === "1")
    await (
      await import("../../web/tests/photos.native.mjs")
    ).testPhotoBrowser({ base, a, png });
  console.log(
    "PASS: private photos, upload policy, retries, crops, grants, ranges, moves and recovery",
  );
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
