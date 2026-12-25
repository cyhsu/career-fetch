/** Append reviewed roles without replacing unrelated CV sections or combining employers. */
export function mergeExperiences(resume, selected) {
  const sections = [];
  for (const [key, title] of [["experiences", "Work Experience"], ["projects", "Projects"]]) {
    const blocks = selected.filter(e => !e.duplicate && e.section === key)
      .map(e => [e.sourceNote, `### ${e.label}`, ...e.facts].join("\n"));
    if (blocks.length) sections.push(`## ${title}\n\n${blocks.join("\n\n")}`);
  }
  if (!sections.length) return resume;
  return [resume, ...sections].filter(Boolean).join("\n\n") + "\n";
}

export function experienceSaveBody(base, selected) {
  const content = mergeExperiences(base.content, selected);
  return content === base.content ? null : { content, expected: base, backup: true };
}
