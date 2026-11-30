export const newWorkspace = {
  id: 'newWorkspace',
  label: 'New workspace',
  description: 'Attaches Harness workspace instructions and tools without creating a workspace.',
  scope: 'message',
  patterns: [
    /\bnew[ \t]+(?:[\w'-]{1,32}[ \t]+){0,5}workspaces?\b/gi,
    /\b(?:creat(?:e[sd]?|ing)|add(?:s|ed|ing)?|start(?:s|ed|ing)?|set(?:s|ting)?[ \t]+up)[ \t]+(?:[\w'-]{1,32}[ \t]+){0,6}workspaces?\b/gi,
  ],
}
