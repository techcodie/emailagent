/**
 * Contacts, import and export (contacts.ts rows of ApiEndpoints). Viewers read; approvers add,
 * edit, import and mark Do not email; only the owner may download everyone as a file.
 */
import { z } from 'zod';
import { exportContactsCsv } from '../../contacts/export.js';
import { CONTACT_FIELDS, previewImport, runImport } from '../../contacts/csv-mapping.js';
import { addContact, getContactDetail, markDoNotEmail, searchContacts, updateContact } from '../../contacts/service.js';
import { ApiHttpError, idParam, parseBody, parseQuery, requireUser, requestState, type ApiPlugin } from './context.js';

/** 5 MB of CSV, plus room for the JSON escaping around it. */
const IMPORT_BODY_LIMIT = 6 * 1024 * 1024 + 64 * 1024;

const filterSchema = z.enum(['all', 'can_email', 'kept_only', 'do_not_email']);
const querySchema = z.object({
  q: z.string().max(200).optional(),
  filter: filterSchema.optional(),
  segment: z.string().max(32).optional(),
  cursor: z.string().max(12).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const consentSchema = z.object({
  method: z.enum(['form', 'written_reply', 'other']),
  at: z.string().min(8).max(40),
  proof: z.string().trim().min(1, 'Please say where the proof is kept').max(500),
  where: z.string().trim().max(300).optional(),
  wording: z.string().trim().max(2000).optional(),
  noticeVersion: z.string().trim().max(100).optional(),
});

const text = (max: number) => z.string().trim().max(max);

const contactSchema = z.object({
  email: z.string().trim().max(254),
  name: text(120).optional(),
  company: text(160).optional(),
  role: text(120).optional(),
  segment: z.string().min(1, 'Please pick a group').max(32),
  country: text(60).optional(),
  source: text(160).optional(),
  consent: consentSchema.nullable(),
});

const patchSchema = z.object({
  name: text(120).nullable().optional(),
  company: text(160).nullable().optional(),
  role: text(120).nullable().optional(),
  segment: z.string().min(1).max(32).optional(),
  country: text(60).nullable().optional(),
  consent: consentSchema.optional(),
});

const noteSchema = z.object({ note: z.string().trim().max(500).optional() });
const previewSchema = z.object({ csv: z.string() });
const importSchema = z.object({
  csv: z.string(),
  mapping: z.record(z.string(), z.enum(CONTACT_FIELDS as unknown as [string, ...string[]]).nullable()),
  defaultSegment: z.string().min(1).max(32),
  consentDefaults: z.object({ method: z.enum(['form', 'written_reply', 'other']), proof: z.string().trim().max(500), where: z.string().trim().max(300).optional() }).nullable(),
  dryRun: z.boolean(),
});
const exportSchema = z.object({ filter: filterSchema.optional(), segment: z.string().max(32).optional() });

export const contactsPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;

  ctx.route('GET /api/contacts', 'viewer', (req) => searchContacts(rt, parseQuery(querySchema, req.query)));

  ctx.route('GET /api/contacts/:id', 'viewer', (req) => {
    const detail = getContactDetail(rt, idParam(req.params));
    if (!detail) throw new ApiHttpError(404, 'not_found', 'That contact does not exist.');
    return detail;
  });

  ctx.route('POST /api/contacts', 'approver', (req) => addContact(rt, parseBody(contactSchema, req.body), ctx.actor(requireUser(req))));

  ctx.route('PATCH /api/contacts/:id', 'approver', (req) => updateContact(rt, idParam(req.params), parseBody(patchSchema, req.body), ctx.actor(requireUser(req))));

  ctx.route('POST /api/contacts/:id/do-not-email', 'approver', (req) =>
    markDoNotEmail(rt, idParam(req.params), parseBody(noteSchema, req.body).note ?? null, ctx.actor(requireUser(req))),
  );

  ctx.route('POST /api/contacts/import/preview', 'approver', (req) => previewImport(parseBody(previewSchema, req.body).csv), { bodyLimit: IMPORT_BODY_LIMIT });

  ctx.route(
    'POST /api/contacts/import',
    'approver',
    (req) => {
      const body = parseBody(importSchema, req.body);
      return runImport(rt, { ...body, mapping: body.mapping as Parameters<typeof runImport>[1]['mapping'] }, ctx.actor(requireUser(req)));
    },
    { bodyLimit: IMPORT_BODY_LIMIT, rateLimitPerMinute: 20 },
  );

  ctx.raw('GET', '/api/contacts/export', 'owner', async (request, reply) => {
    const q = parseQuery(exportSchema, request.query);
    const { csv, rows } = exportContactsCsv(rt, q);
    const user = requestState(request).user;
    if (user) rt.store.audit(ctx.actor(user), 'contacts.export', null, { rows });
    const day = rt.now().toISOString().slice(0, 10);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="contacts-${day}.csv"`)
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .send(csv);
  });
};
