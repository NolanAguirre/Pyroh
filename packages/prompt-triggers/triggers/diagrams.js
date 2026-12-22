export const diagrams = {
  id: 'diagrams',
  label: 'Diagrams',
  description: 'Includes the workspace Diagrams MCP when a message in this conversation mentions diagram or diagrams.',
  scope: 'message',
  patterns: [/\bdiagrams?\b/gi],
}
