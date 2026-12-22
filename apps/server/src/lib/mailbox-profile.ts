/** The sender name and photo of a mailbox that keeps them here (not `capabilities.keepsProfile`). */
import { getZeroAgent, withDb, withFreshDb } from './server-utils';
import { cleanSenderName } from './driver/outgoing-mime';
import profileConfig from './mailbox-profile.json';
import { connection, user } from '../db/schema';
import { ReasonError } from './error-reasons';
import { logError } from './log-error';
import { and, eq } from 'drizzle-orm';
import type { DB } from '../db';
import { env } from '../env';
import { z } from 'zod';

const { nameMaxLength, photoMaxBytes, photoTypes } = profileConfig;

const cleanName = z.string().transform(cleanSenderName);
export const senderName = cleanName.pipe(z.string().min(1).max(nameMaxLength));
/** The same rule for a form where the name may be left empty. */
export const senderNameOrNone = cleanName.pipe(z.string().max(nameMaxLength));

/** Mailbox `id` with the name it sends under: its own, else its holder's. */
export const namedMailbox = async (db: Pick<DB, 'query'>, id: string) => {
  const mailbox = await db.query.connection.findFirst({ where: eq(connection.id, id) });
  if (!mailbox || mailbox.name) return mailbox;
  const holder = await db.query.user.findFirst({
    columns: { name: true },
    where: eq(user.id, mailbox.userId),
  });
  return { ...mailbox, name: holder?.name ?? null };
};

/** Under the mailbox's own prefix, so removing the mailbox deletes them (lib/wipe-mailbox.ts). */
const photosOf = (connectionId: string) => `${connectionId}/photo/`;
/** A photo's file, by the id at the end of its address; an address that isn't ours has no file. */
const photoKey = (connectionId: string, picture: string) =>
  photosOf(connectionId) + picture.split('?v=')[1];

/**
 * Saves a new name or photo address while `userId` still holds the mailbox, and returns the photo
 * address it had. Someone else may have been given the mailbox since the request was let in.
 */
export const saveProfile = (
  connectionId: string,
  userId: string,
  changes: { name: string } | { picture: string | null },
) =>
  withDb((db) =>
    db.transaction(async (tx) => {
      const theirs = and(eq(connection.id, connectionId), eq(connection.userId, userId));
      const [was] = await tx
        .select({ picture: connection.picture })
        .from(connection)
        .where(theirs)
        .for('update');
      if (!was) throw new ReasonError('mailboxNotFound');
      await tx
        .update(connection)
        .set({ ...changes, updatedAt: new Date() })
        .where(theirs);
      return was.picture;
    }),
  );

const refused = () =>
  new ReasonError('photoRefused', { params: { max: photoMaxBytes / 1024 / 1024 } });

/** The uploaded bytes, refused as soon as they pass the limit whatever size was declared. */
const readPhotoUpload = async (request: Request) => {
  if (Number(request.headers.get('Content-Length')) > photoMaxBytes) throw refused();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (let part = await reader?.read(); part?.value; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > photoMaxBytes) {
      await reader?.cancel();
      throw refused();
    }
    chunks.push(part.value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
};

/** A photo's type by its first bytes, or undefined when it is not one we take. */
const photoType = (bytes: Uint8Array) => {
  const start = String.fromCharCode(...bytes.subarray(0, 16));
  return Object.entries(photoTypes).find(([, pattern]) => new RegExp(pattern).test(start))?.[0];
};

/** A leftover file nobody can reach goes with the mailbox, so failing to delete one is only logged. */
const deletePhoto = (connectionId: string, picture: string | null) =>
  picture &&
  env.THREADS_BUCKET.delete(photoKey(connectionId, picture)).catch((error) =>
    logError('mailbox photo removal', error, undefined, { id: connectionId, level: 'warn' }),
  );

/** Makes the uploaded photo the mailbox's: a file of its own, so a failure leaves the old one. */
// shortcut: stored as sent: our browser code re-encodes it first (which drops location data), another
// client's photo keeps its own; upgrade when the server can re-encode images.
export const storePhoto = async (connectionId: string, userId: string, request: Request) => {
  if (!profileConfig.photoUploads) throw new ReasonError('mailboxLacksFeature');
  const bytes = await readPhotoUpload(request);
  const contentType = photoType(bytes);
  if (!contentType) throw refused();
  const picture = `${env.VITE_PUBLIC_BACKEND_URL}/api/mailbox-photos/${connectionId}?v=${crypto.randomUUID()}`;
  await env.THREADS_BUCKET.put(photoKey(connectionId, picture), bytes, {
    httpMetadata: { contentType },
    customMetadata: { userId },
  });
  try {
    await deletePhoto(connectionId, await saveProfile(connectionId, userId, { picture }));
  } catch (error) {
    await deletePhoto(connectionId, picture);
    throw error;
  }
  return picture;
};

export const removePhoto = async (connectionId: string, userId: string) =>
  deletePhoto(connectionId, await saveProfile(connectionId, userId, { picture: null }));

/** The photo at `picture`; without its body when the caller's copy (`headers`) is current. */
export const readPhoto = (connectionId: string, picture: string, headers: Headers) =>
  env.THREADS_BUCKET.get(photoKey(connectionId, picture), { onlyIf: headers });

/**
 * After mailboxes passed to someone (see `passedTo`): the last holder's photo files go, a mailbox
 * still open sends under the new holder's name, and what the last one did to its contacts goes. The
 * mailbox has already moved, so a failure is logged, not thrown.
 */
export const profilesPassed = async (connectionIds: string[]) => {
  for (const id of connectionIds) {
    const steps = [
      async () => {
        const { objects } = await env.THREADS_BUCKET.list({
          prefix: photosOf(id),
          include: ['customMetadata'],
        });
        // By who put it there: the new holder's own can be here before their mailbox names it.
        const now = await withFreshDb((db) =>
          db.query.connection.findFirst({
            columns: { userId: true },
            where: eq(connection.id, id),
          }),
        );
        const old = objects.filter((o) => !now || o.customMetadata?.userId !== now.userId);
        if (old.length) await env.THREADS_BUCKET.delete(old.map((o) => o.key));
      },
      async () => (await getZeroAgent(id, { initializeAuth: false })).readSenderName(),
      async () => (await getZeroAgent(id, { initializeAuth: false })).forgetHolder(),
    ];
    for (const step of steps)
      await step().catch((error) =>
        logError('mailbox profile handover', error, undefined, { id, level: 'warn' }),
      );
  }
};
