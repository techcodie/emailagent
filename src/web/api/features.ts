/**
 * Features and discovery (features.ts rows of ApiEndpoints). Features live in the database;
 * config/features.yaml is imported once. Discovery only proposes: a person ticks what to keep and
 * confirms the rights to each picture before it can ever reach an email.
 */
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import type { FeatureInput } from '../../api/contract.js';
import { deleteFeature, importFeaturesYamlOnce, setFeatureLive } from '../../db/features-repo.js';
import { discoverFeatures } from '../../features/discover.js';
import { fetchPicture, PICTURE_PATH, PICTURE_SEND_MS, pictureSignatureOk, pictureTurn, SAVED_PICTURE_PATH, type Picture } from '../../features/picture.js';
import { featureViewById, listFeatureViews, savedPictureUrls, saveFeatureInput } from '../../features/view.js';
import type { Runtime } from '../../runtime.js';
import { log } from '../../util/log.js';
import { ApiHttpError, parseBody, parseQuery, requireUser, type ApiPlugin } from './context.js';

const imageSchema = z.object({
  id: z.string().max(80).optional(),
  url: z.string().trim().min(1).max(1000),
  alt: z.string().trim().max(200),
  owner: z.string().trim().max(160),
  rights: z.enum(['owned', 'licensed', 'unconfirmed']),
  showsPeople: z.boolean(),
  peopleRelease: z.boolean(),
  aiMade: z.boolean(),
});

const featureSchema = z.object({
  name: z.string().trim().min(1, 'Please give the feature a name').max(80),
  url: z.string().trim().min(1, 'Please add the page address').max(1000),
  description: z.string().trim().max(300).nullable().optional(),
  audience: z.array(z.string().max(32)).max(20),
  priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  live: z.boolean(),
  images: z.array(imageSchema).max(12),
});

const liveSchema = z.object({ live: z.boolean() });

const pictureQuery = z.object({ u: z.string().min(1).max(2000), s: z.string().max(128).optional() });

const acceptSchema = z.object({
  items: z
    .array(
      z.object({
        key: z.string().max(64),
        name: z.string().trim().min(1).max(80),
        url: z.string().trim().min(1).max(1000),
        description: z.string().trim().max(300),
        audience: z.array(z.string().max(32)).max(20),
        live: z.boolean(),
        images: z
          .array(
            z.object({
              url: z.string().trim().min(1).max(1000),
              alt: z.string().trim().max(200),
              owner: z.string().trim().max(160),
              rights: z.enum(['owned', 'licensed']),
              showsPeople: z.boolean(),
              peopleRelease: z.boolean(),
            }),
          )
          .max(4),
      }),
    )
    .min(1, 'Tick at least one feature')
    .max(12),
});

/**
 * Fetches one picture from the website under the site's rules and sends it on. One of four places
 * is held from the fetch until the answer has gone out, or the connection is cut.
 */
async function sendPicture(rt: Runtime, reply: FastifyReply, url: string): Promise<FastifyReply> {
  let free: (() => void) | null = null;
  let picture: Picture;
  try {
    free = await pictureTurn();
    picture = await fetchPicture(rt.cfg, url);
  } catch (err) {
    free?.();
    log.warn('a feature picture could not be loaded', { reason: err instanceof Error && 'reason' in err ? String(err.reason) : err instanceof Error ? err.name : 'unknown' });
    throw new ApiHttpError(404, 'not_found', 'That picture could not be loaded from your website.');
  }
  const done = free;
  const res = reply.raw;
  const timer = setTimeout(() => {
    res.destroy();
    done();
  }, PICTURE_SEND_MS).unref();
  const finished = (): void => {
    clearTimeout(timer);
    done();
  };
  res.once('finish', finished);
  res.once('close', finished);
  // A client that left during the fetch has no 'close' to come.
  if (res.destroyed || res.socket?.destroyed) finished();
  return reply
    .type(picture.contentType)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Cache-Control', 'private, max-age=600')
    .send(picture.body);
}

/** Version 1 installs see their YAML features the first time the page opens. */
function importYaml(rt: Runtime): void {
  try {
    importFeaturesYamlOnce(rt.store, rt.cfg);
  } catch (err) {
    log.warn('features file could not be imported', { error: err instanceof Error ? err.message : 'unknown' });
  }
}

export const featuresPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;

  ctx.route('GET /api/features', 'viewer', () => {
    importYaml(rt);
    return listFeatureViews(rt.store, rt.cfg.tokenSecret);
  });

  ctx.route('POST /api/features', 'approver', (req) => saveFeatureInput(rt.store, rt.cfg, parseBody(featureSchema, req.body), ctx.actor(requireUser(req))));

  ctx.route('PATCH /api/features/:id', 'approver', (req) => {
    const id = req.params.id ?? '';
    const current = featureViewById(rt.store, rt.cfg.tokenSecret, id);
    if (!current) throw new ApiHttpError(404, 'not_found', 'That feature does not exist.');
    const patch = parseBody(featureSchema.partial(), req.body);
    const merged: FeatureInput = {
      name: patch.name ?? current.name,
      url: patch.url ?? current.url,
      description: patch.description === undefined ? current.description : patch.description,
      audience: patch.audience ?? current.audience,
      priority: patch.priority ?? current.priority,
      live: patch.live ?? current.live,
      images: patch.images ?? current.images.map(({ usable: _u, problem: _p, preview: _v, ...img }) => img),
    };
    return saveFeatureInput(rt.store, rt.cfg, merged, ctx.actor(requireUser(req)), { id });
  });

  ctx.route('POST /api/features/:id/live', 'approver', (req) => {
    const id = req.params.id ?? '';
    const { live } = parseBody(liveSchema, req.body);
    if (!setFeatureLive(rt.store, id, live, ctx.actor(requireUser(req)))) throw new ApiHttpError(404, 'not_found', 'That feature does not exist.');
    return featureViewById(rt.store, rt.cfg.tokenSecret, id) as NonNullable<ReturnType<typeof featureViewById>>;
  });

  ctx.route('DELETE /api/features/:id', 'approver', (req) => {
    if (!deleteFeature(rt.store, req.params.id ?? '', ctx.actor(requireUser(req)))) throw new ApiHttpError(404, 'not_found', 'That feature does not exist.');
    return listFeatureViews(rt.store, rt.cfg.tokenSecret);
  });

  ctx.route('POST /api/features/discover', 'approver', () => discoverFeatures({ store: rt.store, cfg: rt.cfg, llm: rt.llm }), { rateLimitPerMinute: 4 });

  // The pictures discovery proposed, through the app: the app's pages load pictures from the app
  // only. Only addresses discovery signed are fetched, under the same rules as discovery.
  ctx.raw('GET', PICTURE_PATH, 'approver', async (request, reply) => {
    const { u, s } = parseQuery(pictureQuery, request.query);
    if (!pictureSignatureOk(rt.cfg.tokenSecret, u, s, 'find')) throw new ApiHttpError(403, 'forbidden', 'This picture address is not valid.');
    return sendPicture(rt, reply, u);
  });

  // Pictures saved on a feature, for everyone who may see Features: the Features page and the
  // feature editor show them from here. The address must be signed for this route and still saved.
  ctx.raw('GET', SAVED_PICTURE_PATH, 'viewer', async (request, reply) => {
    const { u, s } = parseQuery(pictureQuery, request.query);
    if (!pictureSignatureOk(rt.cfg.tokenSecret, u, s, 'saved')) throw new ApiHttpError(403, 'forbidden', 'This picture address is not valid.');
    if (!savedPictureUrls(rt.store).has(u)) throw new ApiHttpError(404, 'not_found', 'That picture is no longer saved on a feature.');
    return sendPicture(rt, reply, u);
  });

  ctx.route('POST /api/features/discover/accept', 'approver', (req) => {
    const actor = ctx.actor(requireUser(req));
    const { items } = parseBody(acceptSchema, req.body);
    rt.store.tx(() => {
      for (const item of items) {
        saveFeatureInput(
          rt.store,
          rt.cfg,
          {
            name: item.name,
            url: item.url,
            description: item.description,
            audience: item.audience,
            live: item.live,
            images: item.images.map((img) => ({ ...img, aiMade: false })),
          },
          actor,
          { source: 'discovered' },
        );
      }
    });
    return listFeatureViews(rt.store, rt.cfg.tokenSecret);
  });
};
