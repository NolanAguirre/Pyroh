const deliverables = `Separate the requested deliverable from actions used to verify it. A restriction on running tests, builds or checks applies to execution. When asked to write or update tests, implement the test files within scope and leave them unrun unless execution is authorized. Respect any explicit ban on authoring them. A suggested command, expected result or optional check does not require execution. Preserve explicit requirements for actual execution or proof. Never infer permission from a card, a recommendation or another ticket.`

const planning = `${deliverables}
Set requiresVerification to true only when actual verification is a required deliverable. Otherwise use false and describe the implementation as the acceptance criterion. Resolve incidental wording using the epic goal, user decisions and established local patterns. Choose a narrow reversible default when it satisfies all requirements. Record any material assumption. Hold only if a required outcome still lacks a safe path within scope.`

const implementation = `${deliverables}
Use established local patterns for harmless wording gaps. Document material assumptions in decisions. When requiresVerification is false and all required work is implemented, report completed with evidence, verified:false for unchecked criteria and skipped checks in unverified. Skipping optional verification alone never belongs in unfinished, deviations or a blocker. Never claim an unperformed check passed or waive a required result.`

module.exports = { planning, implementation }
