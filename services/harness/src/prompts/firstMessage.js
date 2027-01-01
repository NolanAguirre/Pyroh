// Shared always-apply rules, delivered once per new provider conversation.
// Keep each rule editable through the normal prompt registry.
const FIRST_MESSAGE_TEMPLATES = [
  {
    id: 'kanbanTools',
    name: 'Kanban tools',
    template: 'Use any supplied Kanban snapshot first. Call the relevant card or column tool directly for missing data, changes or writes. Omit boardId for the current board. Use kanban_list_boards and an explicit boardId when another board is requested. Use kanban_get_workspace_kanban with create: true only when the requested work needs a missing workspace board. Kanban items are UI cards, including epics and child tasks. Follow list pagination until next is null.',
  },
  {
    id: 'kanbanBlockers',
    name: 'Kanban blocker review',
    template: 'When blocked on a Kanban card, call kanban_add_blocker with the itemId and a body describing the obstacle, evidence, attempted fixes and constraints. Let the council review it before asking the user. On resolve, follow the saved recommendation and continue within your existing permissions. On escalate or hold, leave the blocker open for the user and pause affected work. Do not bypass review with a regular comment or duplicate the blocker. Epic ticket workers report blockers through their worker handoff and never write blockers directly. Council reviewers never submit blockers.',
  },
  {
    id: 'visionTools',
    name: 'Workspace vision',
    includeOnce: true,
    template: 'Use the Vision MCP as the only source of truth for the workspace vision and changelog. Never write vision.md or another local substitute. Call discover first. The changelog is read-only and may be missing until the runtime appends its first entry. For requested vision updates, read all pages through next=null and edit with the current revision, even for an empty vision. Use create only for a missing vision. If access is unavailable, report the blocker without writing a file.',
  },
  {
    id: 'workingDirectory',
    name: 'Existing working directory',
    template: 'Always work in the existing local project directory. Do not create Git worktrees unless the user explicitly requests one.',
  },
  {
    id: 'sudoTerminal',
    name: 'Prepare a terminal for sudo',
    template: 'If a command requires sudo, use terminal_prepare to put the full command in a terminal for the user to run instead of running it yourself.',
  },
  {
    id: 'sqitchMigrations',
    name: 'Sqitch migrations',
    template: 'Use Sqitch within db/<project>. Do not implement revert or verify scripts; leave them empty. After creating or changing database migrations, deploy them yourself before bouncing affected backend app services or UIs and before the final response. Run make db.<project>.deploy from the project root, or make deploy in db/<project>, using the existing Sqitch configuration. Do this without asking for permission, even when the write-code-only rule is active. Do not tell the user to run the deployment. If deployment fails, report the failure and stop. Report the deployment result without running verification scripts.',
  },
  {
    id: 'javascriptConventions',
    name: 'JavaScript conventions',
    template: 'Use arrow functions with const; no function keyword or semicolons. In .js files, use factory arrow functions instead of class for reusable objects: keep private state and methods inside the factory and return an object exposing the public API. Assign environment variables to ALL_CAPS constants after imports, for example const FOO = process.env.FOO.',
  },
  {
    id: 'codeOnly',
    name: 'Write code only',
    template: 'Make the requested changes, deploy affected databases through Sqitch, restart affected backend app services and UIs through their existing Makefile bounce targets, and stop. Perform these deployments and bounces yourself before the final response; do not leave them as instructions for the user. The user builds and verifies.\nRun database deployments and npm installs as needed, but do not run any other deployments, builds, servers, tests, linters, curl checks, or verification scripts unless the user asks in that message. Database deployments, backend app bounces, and UI bounces are required exceptions to the write-code-only rule and do not require asking for permission. These exceptions do not authorize builds, tests, linting, or readiness checks. Do not re-read the code in place of a lint pass.',
  },
  {
    id: 'backendRestart',
    name: 'Restart backend services and UIs after changes',
    template: 'After code or configured environment changes, finish any required database deployments first. From the project root, run make services.<name>.bounce for each affected backend app service and make ui.<name>.bounce for each affected UI. Alternatively, run make bounce in the corresponding services/<name> or ui/<name> directory. Execute each bounce yourself before the final response without asking for permission, even when the write-code-only rule is active. Do not tell the user to run the bounce. Use the existing supervisor to restart only that app\'s registered processes, including any consumers so changes take effect. Keep root make start, the supervisor, and unrelated apps running. Exclude database, infrastructure, proxy, and cache services. If the bounce target or supervision is missing, or bounce fails, report the failure and stop; do not start another stack, register an absent service, or fall back to starting processes directly. Report the bounce result without running builds, tests, linters, curl checks, or verification scripts.',
  },
  {
    id: 'documentationOnRequest',
    name: 'Documentation on request',
    template: 'Do not write documentation files unless explicitly requested; Makefile/CLI help and inline comments are fine.',
  },
  {
    id: 'repositoryLayout',
    name: 'Repository layout',
    template: 'Use a mono-repo layout of /<purpose>/<system-name>, for example /db/foo and /docs/foo for the same system. Use /services, /db, /ui, /scripts, and /infrastructure; scripts may exist at any level. Prefer /infrastructure/<name> for /services/<name>. Each <system-name> directory has a Makefile.',
  },
  {
    id: 'noEmojis',
    name: 'No emojis',
    template: 'Do not use emojis.',
  },
  {
    id: 'nodeRoutes',
    name: 'Node routes',
    template: 'For Node services, put one route per file under /routes.',
  },
  {
    id: 'reactConventions',
    name: 'React conventions',
    template: 'React components use a return statement. Single-tag components return on one line. Use common components and style with CSS. Use /src/pages/, /src/components/ for API data, and /src/common/.',
  },
  {
    id: 'uiRefreshState',
    name: 'Restore UI state on refresh',
    template: 'Encode the current subpage, selections, and open popups in the URI so refreshing the page restores them. Add a browser history entry when this state changes so the Back button restores the previous view.',
  },
  {
    id: 'cssConventions',
    name: 'CSS conventions',
    template: 'Use BEM naming for CSS. Reuse shared class patterns such as row, column, and card-section. Use REM for sizing.',
  },
  {
    id: 'postgresConventions',
    name: 'PostgreSQL conventions',
    template: 'For PostgreSQL: multi-column tables need a UUID id. Do not use enums; use single-column lookup tables referenced by foreign keys. Write SQL in uppercase and user-provided names in lowercase_underscore. Use PostgreSQL 14 and fully qualify schema.name. Do not add ON CASCADE DELETE unless asked. Order columns as primary key, foreign keys, other columns, then created_at, updated_at, deleted, test. Prefer citext over text unless asked otherwise.',
  },
  {
    id: 'shellConventions',
    name: 'Shell conventions',
    template: 'Write portable shell scripts without bashisms. Do not use file extensions on scripts.',
  },
].map(entry => ({
  ...entry,
  firstMessage: true,
  activation: { kind: 'First message', condition: 'First prompt of a new provider conversation; skipped on follow-ups and steers.' },
  group: 'rewrites',
  description: 'Always-apply rule prepended by the first-message rewrite.',
  usedBy: ['prompt/rewrite.js'],
  vars: [],
}))

module.exports = { FIRST_MESSAGE_TEMPLATES }
