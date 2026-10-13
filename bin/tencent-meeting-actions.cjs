'use strict';

// Shared between the adapter and host approval gate. Only these structured actions
// reach the CLI; no command strings, extra flags, or model-supplied consent fields.
const string = (description, maxLength = 200) => ({ type: 'string', minLength: 1, maxLength, description });
const time = string('ISO 8601 time with explicit UTC offset, e.g. 2026-10-09T14:00:00+08:00', 40);
const id = string('Exact meeting ID returned by a meeting query; never invent an ID.', 80);
const recordId = string('The meeting_record_id from list_recordings. This is NOT record_file_id.', 80);
const paging = {
  page_token: string('Cursor returned by the previous page.', 1000),
  page_size: { type: 'integer', minimum: 1, maximum: 20 },
};
const fields = { subject: string('Meeting subject', 100), start: time, end: time };

// `group` is the CLI command word the action lives under: `meeting …` or `record …`.
// Keeping it per-action (rather than hard-coded) is what lets the recording-permission
// flow reuse the same prepare/approve/commit pipeline as meeting mutations.
const definitions = [
  { name: 'list_meetings', group: 'meeting', command: 'list', description: 'List upcoming and ongoing meetings.', properties: { start: time, end: time, ...paging }, required: [] },
  { name: 'list_ended_meetings', group: 'meeting', command: 'list-ended', description: 'List past meetings.', properties: { start: time, end: time, ...paging }, required: [] },
  { name: 'get_meeting', group: 'meeting', command: 'get', description: 'Read meeting details before proposing an update or cancellation.', properties: { meeting_id: id, meeting_code: string('Meeting code', 20) }, required: [] },
  { name: 'create_meeting', group: 'meeting', command: 'create', description: 'Schedule a regular meeting. The host shows the exact proposal and requires human confirmation before execution.', properties: fields, required: ['subject', 'start', 'end'] },
  { name: 'update_meeting', group: 'meeting', command: 'update', description: 'Change a meeting subject or time after reading its details. Human confirmation is required. Supply start and end together; omitted fields remain unchanged.', properties: { meeting_id: id, ...fields, sub_meeting_id: id, meeting_type: { type: 'integer', enum: [0, 1], description: '0 regular meeting; 1 recurring series. Use sub_meeting_id to target one occurrence.' } }, required: ['meeting_id'] },
  { name: 'cancel_meeting', group: 'meeting', command: 'cancel', description: 'Cancel a meeting after reading its details. Human confirmation is required. Specify meeting_type=1 only to cancel the entire recurring series.', properties: { meeting_id: id, sub_meeting_id: id, meeting_type: { type: 'integer', enum: [0, 1] } }, required: ['meeting_id'] },
  {
    name: 'apply_record_permission',
    group: 'record',
    command: 'permission-apply-commit',
    description:
      'Submit a recording-permission application for one meeting record, after the user has seen what ' +
      'will be requested. Recording permission belongs to the meeting creator by default; this asks them ' +
      'to grant access. The host shows the exact application and requires human confirmation before ' +
      'execution; the response carries the approval link the user can follow.',
    properties: { meeting_record_id: recordId, meeting_id: id },
    required: ['meeting_record_id'],
  },
];

const WRITE_NAMES = new Set(['create_meeting', 'update_meeting', 'cancel_meeting', 'apply_record_permission']);
const INTERNAL_NAMES = new Set(['prepare_meeting_change', 'commit_meeting_change', 'discard_meeting_change']);
// Actions whose preparation must additionally fetch the CLI's own preview so the approval
// dialog can show what is actually being asked of the meeting owner.
const PREVIEW_NAMES = new Set(['apply_record_permission']);
const TOOLS = definitions.map(({ name, description, properties, required }) => ({
  name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required },
}));

function definitionFor(name) {
  return definitions.find((row) => row.name === name);
}

function normalizeAction(name, input) {
  const def = definitionFor(name);
  if (!def) throw new Error('Unknown meeting action');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Meeting arguments must be an object');
  const { group, command, properties, required } = def;
  const args = {};
  for (const [key, value] of Object.entries(input)) {
    const schema = properties[key];
    if (!schema) throw new Error(`Unexpected meeting argument: ${key}`);
    if (schema.type === 'integer') {
      if (!Number.isInteger(value) || (schema.enum ? !schema.enum.includes(value) : value < schema.minimum || value > schema.maximum)) throw new Error(`Invalid ${key}`);
      args[key] = value;
    } else {
      if (typeof value !== 'string' || !value.trim() || value.length > schema.maxLength || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Invalid ${key}`);
      args[key] = value.trim();
      if (key === 'start' || key === 'end') {
        if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${key} requires an ISO 8601 time with offset`);
      }
      if (key.endsWith('_id') || key === 'meeting_code') {
        if (!/^\d+$/.test(args[key])) throw new Error(`${key} must be a numeric string from a meeting query`);
      }
    }
  }
  for (const key of required) if (!(key in args)) throw new Error(`${key} is required`);
  if (name === 'get_meeting' && !args.meeting_id && !args.meeting_code) throw new Error('meeting_id or meeting_code is required');
  if (name === 'update_meeting' && !args.subject && !args.start && !args.end) throw new Error('Provide subject or start and end to update');
  if (WRITE_NAMES.has(name) && Boolean(args.start) !== Boolean(args.end)) throw new Error('start and end must be supplied together');
  if (args.start && args.end && Date.parse(args.end) <= Date.parse(args.start)) throw new Error('end must be after start');
  // = keeps a subject beginning with -- from becoming another CLI flag.
  const argv = [group, command, ...Object.entries(args).map(([key, value]) => `--${key.replaceAll('_', '-')}=${value}`)];
  return { args, argv, group, command };
}

module.exports = { TOOLS, WRITE_NAMES, INTERNAL_NAMES, PREVIEW_NAMES, definitions, definitionFor, normalizeAction };
