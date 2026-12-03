import { normalizeText } from '../models/Collection.js';
import { populate } from '../models/index.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';

/** Generic CRUD handlers with pagination, literal search, and whitelisted filters. */
export function crud({ Model, schema, searchFields = [], filters = {}, links = [] }) {
  return {
    list: asyncHandler(async (req, res) => {
      const limit = Math.min(200, Math.max(1, Math.trunc(Number(req.query.limit)) || 50));
      const page = Math.min(Math.floor(Number.MAX_SAFE_INTEGER / limit), Math.max(1, Math.trunc(Number(req.query.page)) || 1));
      const offset = (page - 1) * limit;
      const selected = [];
      for (const [field, choices] of Object.entries(filters)) {
        const value = req.query[field];
        if (typeof value !== 'string' || !value) continue;
        const matches = value.split(',').map((item) => normalizeText(item.trim()));
        const values = choices.filter((choice) => matches.includes(normalizeText(choice)));
        if (!values.length) return res.json({ success: true, data: [], meta: { page, limit, total: 0 } });
        selected.push([field, values]);
      }

      let query = Model.ref.orderBy('createdAt', 'desc');
      if (selected.length) {
        const [field, values] = selected.shift();
        query = values.length === 1 ? query.where(field, '==', values[0]) : query.where(field, 'in', values);
      }

      const search = typeof req.query.search === 'string' && searchFields.length ? normalizeText(req.query.search) : '';
      let rows, total;
      if (search || selected.length) {
        // Firestore does not support case-insensitive substring search.
        const matches = (await Model.read(query)).filter((row) =>
          selected.every(([field, values]) => values.includes(row[field])) &&
          (!search || searchFields.some((field) => normalizeText(String(row[field] ?? '')).includes(search)))
        );
        total = matches.length;
        rows = matches.slice(offset, offset + limit);
      } else {
        total = await Model.count(query);
        rows = offset < total ? await Model.read(query.offset(offset).limit(limit)) : [];
      }
      res.json({ success: true, data: await populate(rows, links), meta: { page, limit, total } });
    }),
    get: asyncHandler(async (req, res) => {
      const row = await Model.get(req.params.id);
      if (!row) throw new ApiError(404, 'Not found');
      const [data] = await populate([row], links);
      res.json({ success: true, data });
    }),
    create: asyncHandler(async (req, res) => {
      const data = await Model.create(schema.parse(req.body));
      res.status(201).json({ success: true, data });
    }),
    update: asyncHandler(async (req, res) => {
      const data = await Model.update(req.params.id, schema.partial().parse(req.body));
      if (!data) throw new ApiError(404, 'Not found');
      res.json({ success: true, data });
    }),
    remove: asyncHandler(async (req, res) => {
      if (!(await Model.remove(req.params.id))) throw new ApiError(404, 'Not found');
      res.json({ success: true, message: 'Deleted' });
    }),
  };
}
