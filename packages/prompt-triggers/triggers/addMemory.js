// Only match a request at a sentence boundary. Quoted examples, negations and
// implementation requests such as "add memory support" are not save commands.
const request = /(?:^|(?<=[.!?]\s))[ \t]*(?:(?:hey|okay|ok|also|and|please)[, \t]+)*(?:(?:can|could|would|will) you (?:please )?|i (?:want|need) you to )?/im
const subject = /(?:(?:(?:this|that|it|these|those)(?:\s+(?:preference|rule|pattern|detail|fact|note|instruction)s?)?|the following|"[^"\n]+"|“[^”\n]+”)\s+)?/
const destination = /(?:to|into|in|as)\s+(?:(?:a|your|my|our|the)\s+)?(?:long[- ]term\s+)?memory\b/
const command = /(?:add|save|store|write|put|commit)\s+/
const memory = /(?:(?:a|the|this|that|a new)\s+)?memory\b/
const end = /(?=\s*(?:$|[.!?,:–—-]|(?:that|please|for me)\b))/im

export const addMemory = {
  id: 'addMemory',
  label: 'Add to memory',
  description: 'Enables direct memory saves for this session after an explicit user request.',
  scope: 'message',
  patterns: [
    new RegExp(request.source + command.source + subject.source + destination.source + end.source, 'gim'),
    new RegExp(request.source + command.source + memory.source + end.source, 'gim'),
  ],
  accepts: match => !((match.input.slice(0, match.index).match(/^[ \t]*(?:```|~~~)/gm)?.length || 0) % 2),
}
