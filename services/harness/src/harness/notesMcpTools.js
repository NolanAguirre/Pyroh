const notes = require('./notes')

const fileProperty = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,119}\\.txt$',
  description: 'Note filename from notes_list, not its display name.' }
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const tools = [
  { name: 'notes_list', description: 'List global UI notepad filenames and display names. Notes are shared across all workspaces.',
    inputSchema: schema({}) },
  { name: 'notes_read', description: 'Read a global UI note. Defaults to notepad.txt. Returns file and text.',
    inputSchema: schema({ file: fileProperty }) },
  { name: 'notes_write', description: 'Replace all text in a global UI note, creating the filename if missing. Empty text clears it. Existing display names are preserved.',
    inputSchema: schema({ file: { ...fileProperty, description: 'Existing or new note filename, not its display name. A missing filename is created.' }, text: { type: 'string' } }, ['file', 'text']) },
  { name: 'notes_create', description: 'Create an empty global UI note. Omit name for the next note-N.txt filename. An existing filename is an error. Returns file and text.',
    inputSchema: schema({ name: { ...fileProperty, description: 'New note filename. Must not already exist. Omit for the next note-N.txt filename.' } }) },
  { name: 'notes_search', description: 'Search global UI note contents for literal text, case-insensitive by default. Returns matches with file, displayName, line (1-based), text (snippet capped at 400 characters), and truncated (whether the snippet omits part of the line). Also returns searchedFiles (files read in this call), top-level truncated (whether more search input remains), and next. Defaults: 50 matches, 100 files per call. Continue while next is non-null, passing its fileOffset/lineOffset with the same query and options, even after empty pages. Concurrent edits can shift results.',
    inputSchema: schema({
      query: { type: 'string', minLength: 1, maxLength: 200 },
      file: fileProperty,
      caseSensitive: { type: 'boolean' },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      maxFiles: { type: 'integer', minimum: 1, maximum: 200 },
      fileOffset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      lineOffset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    }, ['query']) },
]

const handlers = {
  notes_list: () => notes.list(),
  notes_read: (_context, args) => notes.read(args),
  notes_write: (_context, args) => notes.write(args),
  notes_create: (_context, args) => notes.create(args),
  notes_search: (_context, args) => notes.search(args),
}

module.exports = { tools, handlers }
