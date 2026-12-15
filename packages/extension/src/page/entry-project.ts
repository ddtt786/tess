/**
 * @fileoverview Reads a work straight from playentry.org's graphql endpoint.
 *
 * The response is an entry project except for one thing: asset urls are not in
 * it. Entry's own runner builds them from `filename` when it loads the work, so
 * the same rules are applied here and written back as `fileurl`, which is what
 * tessvm's renderer and audio engine read.
 */
import type { EntryProjectLike } from '../../../tessvm/src/runtime/engine.ts';

const GRAPHQL_URL = '/graphql/SELECT_PROJECT';

/** Only the fields tessvm loads, plus the name and thumbnail the player shows. */
export const SELECT_PROJECT = `query SELECT_PROJECT($id: ID!, $groupId: ID) {
  project(id: $id, groupId: $groupId) {
    id
    name
    thumb
    speed
    objects
    variables
    messages
    functions
    tables
    scenes
  }
}`;

export interface EntryWork extends EntryProjectLike {
  id: string;
  name: string;
  /** Path of the work's thumbnail, or null when it has none. */
  thumb: string | null;
}

interface RawAsset {
  fileurl?: string;
  pngurl?: string;
  filename?: string;
  imageType?: string;
  ext?: string;
}

/** Entry's own csrf guard: without this header graphql answers "form tampered with". */
function csrfToken(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

function uploadsBase(): string {
  return `${location.origin}/uploads`;
}

/**
 * Entry's stored names are plain alphanumerics and they build a path, so a name
 * carrying anything else is dropped rather than pasted into a url.
 */
function safeName(value: unknown): string {
  const name = String(value ?? '');
  return /^[A-Za-z0-9]+$/.test(name) ? name : '';
}

/** Entry's static file folders. */
const ASSET_PATH = /^\/(?:uploads|lib|bower_components)\/[A-Za-z0-9_./-]+$/;

/** Same-origin url under a static file folder, without query or hash; null otherwise. */
export function siteAssetUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) {
    return null;
  }
  const origin = globalThis.location?.origin ?? 'https://playentry.org';
  try {
    const url = new URL(value, origin);
    return url.origin === origin && ASSET_PATH.test(url.pathname) ? `${url.origin}${url.pathname}` : null;
  } catch {
    return null;
  }
}

/** The carried url when it is a site file path, else the built one. */
function assetUrl(carried: unknown, built: string): string {
  return siteAssetUrl(carried) ?? built;
}

/** The work's thumbnail url, or null. */
export function thumbUrl(thumb: unknown): string | null {
  return siteAssetUrl(thumb);
}

/** `Entry.EntryObject.getImagePath` — two-level hash folders, then `image/`. */
function imageUrl(picture: RawAsset, type: string): string {
  const name = safeName(picture.filename);
  return `${uploadsBase()}/${name.slice(0, 2)}/${name.slice(2, 4)}/image/${name}.${type}`;
}

/** `Entry.getSoundPath` — same folders, but no `sound/` step and the stored extension. */
function soundUrl(sound: RawAsset): string {
  const name = safeName(sound.filename);
  const ext = /^\.?[A-Za-z0-9]{1,8}$/.test(String(sound.ext ?? '')) ? String(sound.ext) : '.mp3';
  const built = `${uploadsBase()}/${name.slice(0, 2)}/${name.slice(2, 4)}/${name}${ext.startsWith('.') ? ext : `.${ext}`}`;
  return assetUrl(sound.fileurl, built);
}

/**
 * Fills in the asset urls the runner needs, in place.
 *
 * A costume drawn in entry's vector editor is kept twice, as `.svg` and `.png`,
 * and entry's own runner always takes the raster. Both are handed over here and
 * the renderer chooses — the vector while it is small enough to be worth it.
 */
function withAssetUrls(work: EntryWork): EntryWork {
  for (const object of work.objects ?? []) {
    const sprite = (object as { sprite?: { pictures?: RawAsset[]; sounds?: RawAsset[] } }).sprite;
    for (const picture of sprite?.pictures ?? []) {
      if (picture.imageType === 'svg') {
        picture.fileurl = assetUrl(picture.fileurl, imageUrl(picture, 'svg'));
        picture.pngurl = imageUrl(picture, 'png');
      } else {
        picture.fileurl = assetUrl(picture.fileurl, imageUrl(picture, 'png'));
      }
    }
    for (const sound of sprite?.sounds ?? []) {
      sound.fileurl = soundUrl(sound);
    }
  }
  return work;
}

export async function fetchWork(id: string, groupId: string | null = null): Promise<EntryWork> {
  const response = await fetch(GRAPHQL_URL, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json', 'csrf-token': csrfToken() },
    body: JSON.stringify({ query: SELECT_PROJECT, variables: { id, groupId } }),
  });
  if (!response.ok) {
    throw new Error(`작품을 불러오지 못했습니다 (HTTP ${response.status})`);
  }
  const body = (await response.json()) as {
    data?: { project?: EntryWork | null };
    errors?: Array<{ message?: string }>;
  };
  const failure = body.errors?.[0]?.message;
  if (failure) {
    throw new Error(failure);
  }
  const work = body.data?.project;
  if (!work) {
    throw new Error('작품을 찾을 수 없습니다 (비공개이거나 삭제된 작품일 수 있습니다)');
  }
  return withAssetUrls(work);
}
